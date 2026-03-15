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

/** GET /api/config — public config for Mini App (e.g. Biconomy bundler URL per chain). */
const CHAIN_BUNDLER_ENV: Record<number, string> = {
  42161: 'ARBITRUM_BUNDLER_URL',
  8453: 'BASE_BUNDLER_URL',
  10: 'OPTIMISM_BUNDLER_URL',
  137: 'POLYGON_BUNDLER_URL',
};
server.get<{ Querystring: { chainId?: string } }>('/api/config', async (req, reply) => {
  const chainIdParam = req.query.chainId;
  const bundlerUrlByChainId: Record<string, string> = {};
  if (chainIdParam != null) {
    const chainId = parseInt(chainIdParam, 10);
    if (!Number.isInteger(chainId)) return reply.status(400).send({ error: 'chainId must be an integer' });
    const envKey = CHAIN_BUNDLER_ENV[chainId];
    const url = envKey ? process.env[envKey] : undefined;
    const fallback = process.env.BUNDLER_URL ?? process.env.BICONOMY_BUNDLER_URL;
    const resolved = url ?? fallback;
    if (resolved) bundlerUrlByChainId[String(chainId)] = resolved;
  } else {
    for (const [cid, envKey] of Object.entries(CHAIN_BUNDLER_ENV)) {
      const url = process.env[envKey];
      if (url) bundlerUrlByChainId[cid] = url;
    }
    const fallback = process.env.BUNDLER_URL ?? process.env.BICONOMY_BUNDLER_URL;
    if (fallback) {
      for (const cid of Object.keys(CHAIN_BUNDLER_ENV)) {
        if (!bundlerUrlByChainId[cid]) bundlerUrlByChainId[cid] = fallback;
      }
    }
  }
  return reply.send({ bundlerUrlByChainId });
});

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
    include: { network: { select: { chainId: true, name: true, nonfungiblePositionManagerAddress: true, swapRouterAddress: true } } },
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
          pool: { include: { network: { select: { chainId: true, name: true, nonfungiblePositionManagerAddress: true, swapRouterAddress: true, rpcUrl: true } } } },
          positions: { orderBy: { createdAt: 'desc' }, take: 1 },
          snapshots: { orderBy: { createdAt: 'desc' }, take: 1 },
        },
        orderBy: { createdAt: 'desc' },
      },
    },
  });
  if (!wallet) return reply.send([]);

  const poolKeys = wallet.strategies.map((s) => ({
    chainId: s.pool.network.chainId,
    poolAddress: s.pool.poolAddress,
  }));
  const uniqueKeys = Array.from(
    new Map(poolKeys.map((k) => [`${k.chainId}:${k.poolAddress}`, k])).values()
  );
  const prices =
    uniqueKeys.length > 0
      ? await prisma.poolPrice.findMany({
          where: {
            OR: uniqueKeys.map((k) => ({
              chainId_poolAddress: { chainId: k.chainId, poolAddress: k.poolAddress },
            })),
          },
        })
      : [];
  const priceByKey = new Map(prices.map((p) => [`${p.chainId}:${p.poolAddress}`, p.price]));

  return reply.send(
    wallet.strategies.map((s) => {
      const pos = s.positions[0];
      const snap = s.snapshots[0];
      const depositValue = pos?.depositValue != null ? Number(pos.depositValue) : null;
      const positionValue = snap?.positionValue != null ? Number(snap.positionValue) : null;
      const fees = snap?.fees != null ? Number(snap.fees) : null;
      const strategyPnl =
        depositValue != null && positionValue != null && fees != null
          ? positionValue + fees - depositValue
          : null;

      let holdBenchmark: number | null = null;
      let pureIl: number | null = null;
      let netVsHold: number | null = null;

      const price = priceByKey.get(`${s.pool.network.chainId}:${s.pool.poolAddress}`);
      const currentPrice = price != null ? Number(price) : null;
      const amount0 = pos?.amount0 != null ? Number(pos.amount0) : null;
      const amount1 = pos?.amount1 != null ? Number(pos.amount1) : null;

      if (currentPrice != null && amount0 != null && amount1 != null) {
        holdBenchmark = amount0 * currentPrice + amount1;
      } else if (depositValue != null && currentPrice == null) {
        holdBenchmark = depositValue;
      }

      if (holdBenchmark != null && positionValue != null) {
        pureIl = holdBenchmark - positionValue;
      }
      if (holdBenchmark != null && positionValue != null && fees != null) {
        netVsHold = positionValue + fees - holdBenchmark;
      }

      return {
        id: s.id,
        poolId: s.poolId,
        pool: s.pool,
        rangePercent: Number(s.rangePercent),
        tickRangeHalf: s.tickRangeHalf ?? null,
        strategyType: s.strategyType,
        avgAssetPrice: s.avgAssetPrice != null ? Number(s.avgAssetPrice) : null,
        swapShareBps: s.swapShareBps ?? null,
        active: s.active,
        latestPosition: pos ?? null,
        currentPrice: currentPrice ?? null,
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
    })
  );
});

/** GET /api/wallet/session?wallet=0x...&chainId=42161 — check if wallet has session/auth for wallet (and optional chain) */
server.get<{ Querystring: { wallet: string; chainId?: string } }>('/api/wallet/session', async (req, reply) => {
  const walletAddress = req.query.wallet;
  const chainId = req.query.chainId != null ? parseInt(req.query.chainId, 10) : undefined;
  if (!walletAddress) return reply.status(400).send({ error: 'Query wallet is required' });
  if (chainId != null && !Number.isInteger(chainId)) {
    return reply.status(400).send({ error: 'chainId must be an integer' });
  }
  const wallet = await prisma.wallet.findFirst({
    where: { address: { equals: walletAddress, mode: 'insensitive' } },
    select: {
      id: true,
      biconomySessionData: true,
      biconomySignersData: true,
      authMessage: true,
      authSignature: true,
    },
  });
  if (!wallet) {
    return reply.send({ hasSession: false, hasAuthSignature: false });
  }
  if (chainId != null) {
    const chainSession = await prisma.walletSession.findUnique({
      where: { walletId_chainId: { walletId: wallet.id, chainId } },
    });
    if (chainSession) {
      const hasSession =
        chainSession.biconomySessionData != null || chainSession.biconomySignersData != null;
      const hasAuthSignature = !!(chainSession.authMessage && chainSession.authSignature);
      return reply.send({ hasSession, hasAuthSignature });
    }
    return reply.send({ hasSession: false, hasAuthSignature: false });
  }
  const hasSession =
    wallet.biconomySessionData != null || wallet.biconomySignersData != null;
  const hasAuthSignature = !!(wallet.authMessage && wallet.authSignature);
  return reply.send({ hasSession, hasAuthSignature });
});

/** POST /api/wallet/session — save auth signature and/or Biconomy session by wallet (optional chainId for per-chain) */
server.post<{
  Body: {
    walletAddress: string;
    chainId?: number;
    authMessage?: string;
    authSignature?: string;
    sessionData?: unknown;
    signersData?: unknown;
  };
}>(
  '/api/wallet/session',
  { preHandler: [optionalTelegramInitDataHook] },
  async (req, reply) => {
    const { walletAddress, chainId, authMessage, authSignature, sessionData, signersData } = req.body;
    if (!walletAddress) {
      return reply.status(400).send({ error: 'walletAddress is required' });
    }
    let wallet = await prisma.wallet.findFirst({
      where: { address: { equals: walletAddress, mode: 'insensitive' } },
    });
    if (!wallet) {
      wallet = await prisma.wallet.create({ data: { address: walletAddress } });
    }
    if (req.telegramUser) {
      const tid = String(req.telegramUser.id);
      let user = await prisma.user.findUnique({ where: { telegramUserId: tid } });
      if (!user) user = await prisma.user.create({ data: { telegramUserId: tid } });
      if (wallet.userId !== user.id) {
        await prisma.wallet.update({ where: { id: wallet.id }, data: { userId: user.id } });
      }
    }
    const basePath = process.env.BICONOMY_SESSION_STORAGE_PATH ?? './sessionStorageData';
    const accountAddress = (wallet.smartAccountAddress ?? wallet.address).toLowerCase();

    if (chainId != null && Number.isInteger(chainId)) {
      const updatePayload: {
        authMessage?: string;
        authSignature?: string;
        biconomySessionData?: unknown;
        biconomySignersData?: unknown;
      } = {};
      if (authMessage != null) updatePayload.authMessage = authMessage;
      if (authSignature != null) updatePayload.authSignature = authSignature;
      if (sessionData != null) {
        updatePayload.biconomySessionData = typeof sessionData === 'string' ? JSON.parse(sessionData) : sessionData;
      }
      if (signersData != null) {
        updatePayload.biconomySignersData = typeof signersData === 'string' ? JSON.parse(signersData) : signersData;
      }
      if (Object.keys(updatePayload).length > 0) {
        await prisma.walletSession.upsert({
          where: { walletId_chainId: { walletId: wallet.id, chainId } },
          create: { walletId: wallet.id, chainId, ...updatePayload },
          update: updatePayload,
        });
        if (sessionData != null || signersData != null) {
          try {
            const fs = await import('fs');
            const path = await import('path');
            const dir = path.resolve(basePath, String(chainId));
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
            const prefix = accountAddress;
            if (sessionData != null) {
              fs.writeFileSync(
                path.join(dir, `${prefix}_sessions.json`),
                typeof sessionData === 'string' ? sessionData : JSON.stringify(sessionData),
                'utf8'
              );
            }
            if (signersData != null) {
              fs.writeFileSync(
                path.join(dir, `${prefix}_signers.json`),
                typeof signersData === 'string' ? signersData : JSON.stringify(signersData),
                'utf8'
              );
            }
            server.log.info({ walletId: wallet.id, chainId }, 'Biconomy session written to per-chain path');
          } catch (err) {
            server.log.error({ err, walletId: wallet.id, chainId }, 'Failed to write session to file');
          }
        }
      }
      return reply.send({ ok: true, message: 'Session data saved for chain' });
    }

    const updateData: {
      authMessage?: string;
      authSignature?: string;
      biconomySessionData?: unknown;
      biconomySignersData?: unknown;
    } = {};
    if (authMessage != null) updateData.authMessage = authMessage;
    if (authSignature != null) updateData.authSignature = authSignature;
    if (sessionData != null) {
      updateData.biconomySessionData = typeof sessionData === 'string' ? JSON.parse(sessionData) : sessionData;
    }
    if (signersData != null) {
      updateData.biconomySignersData = typeof signersData === 'string' ? JSON.parse(signersData) : signersData;
    }
    if (Object.keys(updateData).length > 0) {
      await prisma.wallet.update({ where: { id: wallet.id }, data: updateData });
      if (sessionData != null || signersData != null) {
        try {
          const fs = await import('fs');
          const path = await import('path');
          const dir = path.resolve(basePath);
          if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
          const prefix = accountAddress;
          if (sessionData != null) {
            fs.writeFileSync(
              path.join(dir, `${prefix}_sessions.json`),
              typeof sessionData === 'string' ? sessionData : JSON.stringify(sessionData),
              'utf8'
            );
          }
          if (signersData != null) {
            fs.writeFileSync(
              path.join(dir, `${prefix}_signers.json`),
              typeof signersData === 'string' ? signersData : JSON.stringify(signersData),
              'utf8'
            );
          }
          server.log.info({ walletId: wallet.id }, 'Biconomy session written to session storage path');
        } catch (err) {
          server.log.error({ err, walletId: wallet.id }, 'Failed to write session to file');
        }
      }
    }
    return reply.send({ ok: true, message: 'Session data saved' });
  }
);

/** POST /api/strategy/:strategyId/position — register a position after user has minted on-chain (MVP: manual mint from frontend). */
server.post<{
  Params: { strategyId: string };
  Body: { tokenId: string; lowerTick: number; upperTick: number };
}>('/api/strategy/:strategyId/position', async (req, reply) => {
  const { strategyId } = req.params;
  const { tokenId, lowerTick, upperTick } = req.body;
  if (!tokenId || lowerTick == null || upperTick == null) {
    return reply.status(400).send({ error: 'tokenId, lowerTick, upperTick are required' });
  }
  const strategy = await prisma.strategy.findUnique({ where: { id: strategyId } });
  if (!strategy) return reply.status(404).send({ error: 'Strategy not found' });
  const position = await prisma.position.create({
    data: { strategyId, tokenId: String(tokenId), lowerTick, upperTick },
  });
  return reply.status(201).send({ position: { id: position.id, tokenId: position.tokenId, lowerTick: position.lowerTick, upperTick: position.upperTick } });
});

/** POST /api/strategy/create — create strategy for a specific Uniswap v3 pool.
 * For mid-range rebalance in the same pool, pass strategyType = "swap_middle".
 */
server.post<{
  Body: {
    walletAddress: string;
    poolId: string;
    rangePercent: number;
    /** Half-width of tick range in steps (±N). When provided, used for tick-based range instead of rangePercent. */
    tickRangeHalf?: number;
    strategyType: string;
    avgAssetPrice?: number;
    /** Optional: share of collected single-sided balance to swap on rebalance (0–10000 bps, default 5000). */
    swapShareBps?: number;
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
  try {
    const {
      walletAddress,
      poolId,
      rangePercent,
      tickRangeHalf,
      strategyType,
      avgAssetPrice,
      swapShareBps,
      amount0Desired,
      amount1Desired,
    } = req.body;
    if (!walletAddress || !poolId || !strategyType) {
      return reply.status(400).send({
        error: 'walletAddress, poolId, strategyType are required',
      });
    }
    if (rangePercent == null && (tickRangeHalf == null || tickRangeHalf < 1)) {
      return reply.status(400).send({
        error: 'Either rangePercent or tickRangeHalf (>= 1) is required',
      });
    }
    if (swapShareBps != null) {
      if (!Number.isInteger(swapShareBps) || swapShareBps < 0 || swapShareBps > 10_000) {
        return reply
          .status(400)
          .send({ error: 'swapShareBps must be an integer between 0 and 10000 (basis points)' });
      }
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
        rangePercent: rangePercent ?? 1,
        tickRangeHalf: tickRangeHalf != null && tickRangeHalf >= 1 ? tickRangeHalf : undefined,
        strategyType,
        avgAssetPrice: avgAssetPrice != null ? avgAssetPrice : undefined,
        executionType: 'biconomy',
        swapShareBps: swapShareBps != null ? swapShareBps : undefined,
      },
      include: { pool: { include: { network: true } } },
    });

    // Mint job is enqueued only after delegation (when user signs Biconomy session), so the worker has the session when it runs.
    return reply.status(201).send({
      strategy: {
        id: strategy.id,
        poolId: strategy.poolId,
        pool: strategy.pool,
        rangePercent: Number(strategy.rangePercent),
        tickRangeHalf: strategy.tickRangeHalf ?? null,
        strategyType: strategy.strategyType,
        avgAssetPrice: strategy.avgAssetPrice != null ? Number(strategy.avgAssetPrice) : null,
        swapShareBps: strategy.swapShareBps ?? null,
        createdAt: strategy.createdAt,
      },
      jobId: null,
      positionCreated: false,
      message: 'Strategy created. Complete the delegation step (sign session) to open the position.',
    });
  } catch (err) {
    req.log?.error?.(err);
    return reply.status(500).send({
      error: err instanceof Error ? err.message : String(err),
    });
  }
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

/** POST /api/strategy/rebalance — manual rebalance trigger for a specific strategy.
 * Primary flow: automatic rebalance comes from Strategy Engine cron; this endpoint is for
 * manual overrides (e.g. user taps "Rebalance now" in the UI).
 */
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

server.post<{
  Params: { strategyId: string };
  Body: {
    signedMessage?: string;
    delegationPayload?: string;
    /** Biconomy session data: content for {account}_sessions.json (so the execution worker can load the session). */
    sessionData?: unknown;
    /** Biconomy signers data: content for {account}_signers.json. */
    signersData?: unknown;
    /** Smart account address (from Biconomy); worker uses this as "from" for userOps. */
    smartAccountAddress?: string;
    /** Token amounts in wei for initial mint; required when delegating a strategy that has no position yet (mint job is enqueued after session is saved). */
    amount0Desired?: string;
    amount1Desired?: string;
  };
}>(
  '/api/strategy/:strategyId/delegate',
  { preHandler: [optionalTelegramInitDataHook] },
  async (req, reply) => {
    const { strategyId } = req.params;
    const { signedMessage, delegationPayload, sessionData, signersData, smartAccountAddress, amount0Desired, amount1Desired } = req.body;
    const strategy = await prisma.strategy.findUnique({
      where: { id: strategyId },
      include: { wallet: true, positions: { take: 1 } },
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

    if (sessionData != null || signersData != null || smartAccountAddress != null) {
      try {
        const updateData: {
          biconomySessionData?: unknown;
          biconomySignersData?: unknown;
          smartAccountAddress?: string;
        } = {};
        if (sessionData != null) updateData.biconomySessionData = typeof sessionData === 'string' ? JSON.parse(sessionData) : sessionData;
        if (signersData != null) updateData.biconomySignersData = typeof signersData === 'string' ? JSON.parse(signersData) : signersData;
        if (smartAccountAddress != null) updateData.smartAccountAddress = smartAccountAddress;
        await prisma.wallet.update({
          where: { id: strategy.walletId },
          data: updateData,
        });
        const accountAddress = (updateData.smartAccountAddress ?? strategy.wallet.smartAccountAddress ?? strategy.wallet.address).toLowerCase();
        const basePath = process.env.BICONOMY_SESSION_STORAGE_PATH ?? './sessionStorageData';
        const fs = await import('fs');
        const path = await import('path');
        const dir = path.resolve(basePath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const filePrefix = accountAddress;
        if (sessionData != null) {
          fs.writeFileSync(
            path.join(dir, `${filePrefix}_sessions.json`),
            typeof sessionData === 'string' ? sessionData : JSON.stringify(sessionData),
            'utf8'
          );
        }
        if (signersData != null) {
          fs.writeFileSync(
            path.join(dir, `${filePrefix}_signers.json`),
            typeof signersData === 'string' ? signersData : JSON.stringify(signersData),
            'utf8'
          );
        }
        server.log.info({ strategyId, walletId: strategy.walletId }, 'Biconomy session saved to DB and session storage path');

        // Enqueue mint job only after session is saved, so the worker has the session when it runs.
        if (strategy.positions.length === 0 && amount0Desired != null && amount1Desired != null) {
          const job = await addMintFirstPositionJob(strategyId, amount0Desired, amount1Desired);
          server.log.info({ strategyId, jobId: job.id }, 'Mint first position job enqueued after delegation');
        }
      } catch (err) {
        server.log.error({ err, strategyId }, 'Failed to save Biconomy session');
        return reply.status(500).send({ error: 'Failed to save session data for execution worker' });
      }
    }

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
