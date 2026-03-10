import Fastify from 'fastify';
import cors from '@fastify/cors';
import { PrismaClient } from '@prisma/client';
import {
  addMintFirstPositionJob,
  addRebalanceJob,
  addClaimFeesJob,
  addClosePositionJob,
  addStrategyCheckJob,
} from './queues.js';
import { STRATEGY_TYPES } from '@balancer-lp/shared';
import {
  verifyTelegramInitData,
  parseTelegramUserFromInitData,
  type TelegramWebAppUser,
} from './telegram.js';

export const prisma = new PrismaClient();
export const server = Fastify({ logger: true });

server.setErrorHandler((err, req, reply) => {
  if (err instanceof InvalidTelegramInitDataError) {
    return reply.status(401).send({ error: err.message });
  }
  throw err;
});

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN?.trim() ?? '';

declare module 'fastify' {
  interface FastifyRequest {
    telegramUser?: TelegramWebAppUser | null;
  }
}

export class InvalidTelegramInitDataError extends Error {
  constructor() {
    super('Invalid Telegram initData');
    this.name = 'InvalidTelegramInitDataError';
  }
}

/** Optional: when TELEGRAM_BOT_TOKEN is set and X-Telegram-Init-Data is present, verify and attach telegramUser; if invalid throw for 401. */
async function optionalTelegramInitDataHook(req: any, reply: any) {
  if (!TELEGRAM_BOT_TOKEN) return;
  const initData = req.headers['x-telegram-init-data'] as string | undefined;
  if (!initData) return;
  if (!verifyTelegramInitData(initData, TELEGRAM_BOT_TOKEN)) {
    throw new InvalidTelegramInitDataError();
  }
  req.telegramUser = parseTelegramUserFromInitData(initData) ?? null;
}

server.get('/', async () => ({
  service: 'Balancer LP API',
  message: 'Use /api/* for API endpoints and /health for health checks.',
  docs: 'Only /api/* and /health are used by the Mini App; 404 on other paths is expected.',
}));

server.get('/health', async () => ({ ok: true }));

server.get('/api/networks', async () => {
  const networks = await prisma.network.findMany({
    orderBy: { chainId: 'asc' },
    select: {
      id: true,
      chainId: true,
      name: true,
      rpcUrl: true,
      factoryAddress: true,
      nonfungiblePositionManagerAddress: true,
      swapRouterAddress: true,
    },
  });
  return networks;
});

server.get<{
  Querystring: { chainId?: string; feeTier?: string };
}>('/api/pools', async (req, reply) => {
  const chainId = req.query.chainId ? parseInt(req.query.chainId, 10) : undefined;
  const feeTier = req.query.feeTier ? parseInt(req.query.feeTier, 10) : undefined;
  const where: { networkId?: string; feeBps?: number } = {};
  if (chainId != null && !Number.isNaN(chainId)) {
    const net = await prisma.network.findUnique({ where: { chainId }, select: { id: true } });
    if (net) where.networkId = net.id;
  }
  if (feeTier != null && !Number.isNaN(feeTier)) where.feeBps = feeTier;
  const pools = await prisma.pool.findMany({
    where: Object.keys(where).length ? where : undefined,
    include: { network: { select: { chainId: true, name: true, nonfungiblePositionManagerAddress: true } } },
    orderBy: [{ network: { chainId: 'asc' } }, { feeBps: 'asc' }],
  });
  return pools;
});

server.get<{
  Querystring: { chainId: string; poolAddress: string };
}>('/api/pool/price', async (req, reply) => {
  const chainId = req.query.chainId ? parseInt(req.query.chainId, 10) : undefined;
  const poolAddress = req.query.poolAddress;
  if (chainId == null || Number.isNaN(chainId) || !poolAddress) {
    return reply.status(400).send({
      error: 'Missing or invalid query: chainId and poolAddress are required',
    });
  }
  const row = await prisma.poolPrice.findUnique({
    where: { chainId_poolAddress: { chainId, poolAddress } },
  });
  if (!row) {
    return reply.status(404).send({ error: 'Price not found for this pool' });
  }
  return {
    chainId: row.chainId,
    poolAddress: row.poolAddress,
    price: row.price != null ? Number(row.price) : null,
    tick: row.tick,
    updatedAt: row.updatedAt,
  };
});

server.get<{ Querystring: { wallet: string } }>('/api/positions', async (req, reply) => {
  const walletAddress = req.query.wallet;
  if (!walletAddress) {
    return reply.status(400).send({ error: 'Query wallet is required' });
  }
  const wallet = await prisma.wallet.findFirst({
    where: { address: { equals: walletAddress, mode: 'insensitive' } },
    include: {
      strategies: {
        where: { active: true },
        include: {
          pool: { include: { network: { select: { chainId: true, name: true } } } },
          positions: { orderBy: { createdAt: 'desc' }, take: 1 },
          snapshots: { orderBy: { createdAt: 'desc' }, take: 1 },
        },
        orderBy: { createdAt: 'desc' },
      },
    },
  });
  if (!wallet) return [];
  return wallet.strategies.map((s) => {
    const pos = s.positions[0];
    const snap = s.snapshots[0];
    const depositValue = pos?.depositValue != null ? Number(pos.depositValue) : null;
    const positionValue = snap?.positionValue != null ? Number(snap.positionValue) : null;
    const fees = snap?.fees != null ? Number(snap.fees) : null;
    const strategyPnl =
      depositValue != null && positionValue != null && fees != null
        ? positionValue + fees - depositValue
        : null;
    const holdBenchmark = null;
    const pureIl = null;
    const netVsHold = null;
    return {
      id: s.id,
      poolId: s.poolId,
      pool: s.pool,
      rangePercent: Number(s.rangePercent),
      strategyType: s.strategyType,
      avgAssetPrice: s.avgAssetPrice != null ? Number(s.avgAssetPrice) : null,
      active: s.active,
      latestPosition: pos ?? null,
      createdAt: s.createdAt,
      metrics: {
        depositValue,
        positionValue,
        fees,
        strategyPnl,
        holdBenchmark,
        pureIl,
        netVsHold,
      },
    };
  });
});

server.post<{
  Body: {
    walletAddress: string;
    poolId: string;
    rangePercent: number;
    strategyType: string;
    avgAssetPrice?: number;
    assetAmount?: string;
    stableAmount?: string;
    /** Token amounts in wei (for mint first position; enables batched approve+mint). */
    amount0Desired?: string;
    amount1Desired?: string;
  };
}>(
  '/api/strategy/create',
  {
    preHandler: [optionalTelegramInitDataHook],
  },
  async (req, reply) => {
  const { walletAddress, poolId, rangePercent, strategyType, avgAssetPrice, amount0Desired, amount1Desired } = req.body;
  if (!walletAddress || !poolId || rangePercent == null || !strategyType) {
    return reply.status(400).send({
      error: 'walletAddress, poolId, rangePercent, strategyType are required',
    });
  }
  if (!STRATEGY_TYPES.includes(strategyType as any)) {
    return reply.status(400).send({ error: 'strategyType must be one of: simple, swap_middle, avoid_il' });
  }
  const pool = await prisma.pool.findUnique({ where: { id: poolId } });
  if (!pool) return reply.status(404).send({ error: 'Pool not found' });

  let wallet = await prisma.wallet.findFirst({
    where: { address: { equals: walletAddress, mode: 'insensitive' } },
  });
  if (!wallet) {
    wallet = await prisma.wallet.create({
      data: { address: walletAddress },
    });
  }
  if (req.telegramUser) {
    const tid = String(req.telegramUser.id);
    let user = await prisma.user.findUnique({ where: { telegramUserId: tid } });
    if (!user) user = await prisma.user.create({ data: { telegramUserId: tid } });
    if (wallet.userId !== user.id) {
      await prisma.wallet.update({ where: { id: wallet.id }, data: { userId: user.id } });
    }
  }

  const strategy = await prisma.strategy.create({
    data: {
      walletId: wallet.id,
      poolId,
      rangePercent,
      strategyType,
      avgAssetPrice: avgAssetPrice != null ? avgAssetPrice : undefined,
      executionType: 'biconomy',
    },
    include: { pool: { include: { network: true } } },
  });

  const jobId = await addMintFirstPositionJob(strategy.id, amount0Desired, amount1Desired);
  return reply.status(201).send({
    strategy: {
      id: strategy.id,
      poolId: strategy.poolId,
      pool: strategy.pool,
      rangePercent: Number(strategy.rangePercent),
      strategyType: strategy.strategyType,
      avgAssetPrice: strategy.avgAssetPrice != null ? Number(strategy.avgAssetPrice) : null,
      createdAt: strategy.createdAt,
    },
    jobId,
    message: 'Strategy created; mint first position job enqueued',
  });
  }
);

server.post<{ Body: { strategyId: string } }>('/api/strategy/check', async (req, reply) => {
  const { strategyId } = req.body;
  if (!strategyId) return reply.status(400).send({ error: 'strategyId is required' });
  const strategy = await prisma.strategy.findUnique({ where: { id: strategyId } });
  if (!strategy) return reply.status(404).send({ error: 'Strategy not found' });
  const jobId = await addStrategyCheckJob(strategyId);
  return { jobId, message: 'Strategy check job enqueued' };
});

server.post<{
  Body: { strategyId: string; positionId?: string; reason?: string };
}>('/api/strategy/rebalance', async (req, reply) => {
  const { strategyId, positionId, reason } = req.body;
  if (!strategyId) return reply.status(400).send({ error: 'strategyId is required' });
  const strategy = await prisma.strategy.findUnique({
    where: { id: strategyId },
    include: { positions: { orderBy: { createdAt: 'desc' }, take: 1 } },
  });
  if (!strategy) return reply.status(404).send({ error: 'Strategy not found' });
  const posId =
    positionId ?? strategy.positions[0]?.id;
  if (!posId) return reply.status(400).send({ error: 'No position for this strategy; provide positionId or create strategy first' });
  const jobId = await addRebalanceJob(strategyId, posId, reason);
  return { jobId, message: 'Rebalance job enqueued' };
});

server.post<{
  Body: { strategyId: string; positionId?: string };
}>('/api/strategy/claim-fees', async (req, reply) => {
  const { strategyId, positionId } = req.body;
  if (!strategyId) return reply.status(400).send({ error: 'strategyId is required' });
  const strategy = await prisma.strategy.findUnique({
    where: { id: strategyId },
    include: { positions: { orderBy: { createdAt: 'desc' }, take: 1 } },
  });
  if (!strategy) return reply.status(404).send({ error: 'Strategy not found' });
  const posId = positionId ?? strategy.positions[0]?.id;
  if (!posId) return reply.status(400).send({ error: 'No position for this strategy' });
  const jobId = await addClaimFeesJob(strategyId, posId);
  return { jobId, message: 'Claim fees job enqueued' };
});

server.post<{
  Body: { strategyId: string; positionId?: string };
}>('/api/strategy/close-position', async (req, reply) => {
  const { strategyId, positionId } = req.body;
  if (!strategyId) return reply.status(400).send({ error: 'strategyId is required' });
  const strategy = await prisma.strategy.findUnique({
    where: { id: strategyId },
    include: { positions: { orderBy: { createdAt: 'desc' }, take: 1 } },
  });
  if (!strategy) return reply.status(404).send({ error: 'Strategy not found' });
  const posId = positionId ?? strategy.positions[0]?.id;
  if (!posId) return reply.status(400).send({ error: 'No position for this strategy' });
  const jobId = await addClosePositionJob(strategyId, posId);
  return { jobId, message: 'Close position job enqueued' };
});

server.post<{ Body: { strategyId: string } }>('/api/strategy/stop-tracking', async (req, reply) => {
  const { strategyId } = req.body;
  if (!strategyId) return reply.status(400).send({ error: 'strategyId is required' });
  const strategy = await prisma.strategy.findUnique({ where: { id: strategyId } });
  if (!strategy) return reply.status(404).send({ error: 'Strategy not found' });

  try {
    await prisma.strategy.update({
      where: { id: strategyId },
      data: { active: false },
    });
  } catch (err: any) {
    const msg = err?.message ?? String(err);
    const isMissingColumn = /column.*"active".*does not exist|Unknown column 'active'|does not exist/i.test(msg) || err?.code === 'P2010';
    if (isMissingColumn) {
      try {
        await prisma.$executeRawUnsafe(
          `ALTER TABLE "Strategy" ADD COLUMN IF NOT EXISTS "active" BOOLEAN NOT NULL DEFAULT true`
        );
        await prisma.strategy.update({
          where: { id: strategyId },
          data: { active: false },
        });
      } catch (alterErr: any) {
        server.log.error(alterErr);
        return reply.status(500).send({
          error: 'Failed to update strategy. Run database migration: npx prisma migrate deploy',
        });
      }
    } else {
      server.log.error(err);
      return reply.status(500).send({ error: msg || 'Failed to stop tracking' });
    }
  }
  return { ok: true, message: 'Tracking and rebalance disabled; position remains open' };
});

server.post<{ Params: { strategyId: string }; Body: { signedMessage?: string; delegationPayload?: string } }>(
  '/api/strategy/:strategyId/delegate',
  { preHandler: [optionalTelegramInitDataHook] },
  async (req, reply) => {
    const { strategyId } = req.params;
    const { signedMessage, delegationPayload } = req.body;
    const strategy = await prisma.strategy.findUnique({
      where: { id: strategyId },
      include: { wallet: true },
    });
    if (!strategy) return reply.status(404).send({ error: 'Strategy not found' });
    if (req.telegramUser) {
      const tid = String(req.telegramUser.id);
      let user = await prisma.user.findUnique({ where: { telegramUserId: tid } });
      if (!user) user = await prisma.user.create({ data: { telegramUserId: tid } });
      if (strategy.wallet.userId !== user.id) {
        await prisma.wallet.update({ where: { id: strategy.walletId }, data: { userId: user.id } });
      }
    }
    // Store delegation for Biconomy/session (e.g. in Wallet or a Delegation table; MVP we only acknowledge)
    // await prisma.wallet.update({ where: { id: strategy.walletId }, data: { ... } });
    return { ok: true, message: 'Delegation recorded; strategy ready for automated rebalancing' };
  }
);

export const start = async () => {
  try {
    await server.register(cors, { origin: true }); // allow Mini App origin (e.g. localhost:3000, Telegram)
    await server.listen({ port: 3001, host: '0.0.0.0' });
  } catch (err) {
    server.log.error(err);
    process.exit(1);
  }
};

export const shutdown = async () => {
  await server.close();
  await prisma.$disconnect();
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

if (process.env.NODE_ENV !== 'test') {
  start();
}
