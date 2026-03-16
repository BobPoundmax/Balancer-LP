import Fastify from 'fastify';
import cors from '@fastify/cors';
import { Prisma, PrismaClient } from '@prisma/client';
import {
  addMintFirstPositionJob,
  addRebalanceJob,
  addClaimFeesJob,
  addClosePositionJob,
  addStrategyCheckJob,
} from './queues.js';
import { STRATEGY_TYPES, tickToPrice } from '@balancer-lp/shared';
import { getOwnerPositionTokenIds, getPosition } from '@balancer-lp/blockchain';
import { Contract, JsonRpcProvider, VoidSigner } from 'ethers';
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

type StrategyListItem = {
  id: string;
  poolId: string;
  pool: any;
  rangePercent: number;
  tickRangeHalf: number | null;
  strategyType: string;
  avgAssetPrice: number | null;
  swapShareBps: number | null;
  active: boolean;
  latestPosition: any | null;
  currentPrice: number | null;
  createdAt: Date;
  metrics: {
    depositValue: number | null;
    positionValue: number | null;
    fees: number | null;
    strategyPnl: number | null;
    holdBenchmark: number | null;
    pureIl: number | null;
    netVsHold: number | null;
  };
};

type SupportedOpenPosition = {
  chainId: number;
  tokenId: string;
  lowerTick: number;
  upperTick: number;
  fee: number;
  currentPrice: number | null;
  lowerPrice: number;
  upperPrice: number;
  estimatedPositionValue: number | null;
  estimatedFeesValue: number | null;
  pool: {
    id: string;
    poolAddress: string;
    token0Address: string;
    token1Address: string;
    token0Symbol: string;
    token1Symbol: string;
    feeBps: number;
    tickSpacing: number;
    network: {
      chainId: number;
      name: string;
      rpcUrl: string;
      nonfungiblePositionManagerAddress: string;
      swapRouterAddress: string | null;
    };
  };
};

const ERC20_DECIMALS_ABI = ['function decimals() view returns (uint8)'] as const;
const MAX_UINT128 = (BigInt(1) << BigInt(128)) - BigInt(1);
const FALLBACK_DECIMALS_BY_SYMBOL: Record<string, number> = {
  USDC: 6,
  USDT: 6,
  WETH: 18,
  ETH: 18,
  WBTC: 8,
};
const CHAIN_BUNDLER_ENV: Record<number, string> = {
  42161: 'ARBITRUM_BUNDLER_URL',
  8453: 'BASE_BUNDLER_URL',
  10: 'OPTIMISM_BUNDLER_URL',
  137: 'POLYGON_BUNDLER_URL',
};
const CHAIN_PAYMASTER_ENV: Record<number, string> = {
  42161: 'ARBITRUM_PAYMASTER_URL',
  8453: 'BASE_PAYMASTER_URL',
  10: 'OPTIMISM_PAYMASTER_URL',
  137: 'POLYGON_PAYMASTER_URL',
};
type AAGasMode = 'sponsored' | 'prefund' | 'auto';
type AAPreflightCode =
  | 'AA_OK_SPONSORED'
  | 'AA_OK_PREFUND'
  | 'AA_PREFUND_CHECK_DEFERRED'
  | 'AA_BUNDLER_MISSING'
  | 'AA_PAYMASTER_MISSING'
  | 'AA_PREFUND_REQUIRED'
  | 'AA_PREFUND_UNKNOWN_SMART_ACCOUNT'
  | 'AA_PREFLIGHT_RPC_ERROR';
type AAPreflightResult = {
  ok: boolean;
  code: AAPreflightCode;
  mode: AAGasMode;
  chainId: number;
  message: string;
  requiredAction?: string;
  smartAccountAddress?: string;
  nativeBalanceWei?: string;
};

function getAAGasMode(): AAGasMode {
  const raw = (process.env.AA_GAS_MODE ?? 'auto').trim().toLowerCase();
  if (raw === 'sponsored' || raw === 'prefund' || raw === 'auto') return raw;
  return 'auto';
}

function getPaymasterUrlForChain(chainId: number): string | undefined {
  const perChainEnv = CHAIN_PAYMASTER_ENV[chainId];
  const perChain = perChainEnv ? process.env[perChainEnv]?.trim() : undefined;
  if (perChain) return perChain;
  const fallback = process.env.BICONOMY_PAYMASTER_URL?.trim();
  return fallback ? fallback : undefined;
}

function getPaymasterRequiredAction(chainId: number): string {
  const perChainEnv = CHAIN_PAYMASTER_ENV[chainId];
  if (perChainEnv) {
    return `Set ${perChainEnv} (preferred) or BICONOMY_PAYMASTER_URL, or switch AA_GAS_MODE to auto/prefund`;
  }
  return 'Set BICONOMY_PAYMASTER_URL or switch AA_GAS_MODE to auto/prefund';
}

function resolveBundlerUrlForChain(chainId: number): string | undefined {
  const envKey = CHAIN_BUNDLER_ENV[chainId];
  const perChain = envKey ? process.env[envKey] : undefined;
  return perChain ?? process.env.BUNDLER_URL ?? process.env.BICONOMY_BUNDLER_URL ?? undefined;
}

async function runAAPreflight(params: {
  chainId: number;
  rpcUrl: string;
  smartAccountAddress?: string;
  requireSmartAccount?: boolean;
}): Promise<AAPreflightResult> {
  const { chainId, rpcUrl, smartAccountAddress, requireSmartAccount = false } = params;
  const mode = getAAGasMode();
  const bundlerUrl = resolveBundlerUrlForChain(chainId);
  if (!bundlerUrl) {
    return {
      ok: false,
      code: 'AA_BUNDLER_MISSING',
      mode,
      chainId,
      message: `No Biconomy bundler URL for chain ${chainId}`,
      requiredAction: `Configure ${CHAIN_BUNDLER_ENV[chainId] ?? 'BUNDLER_URL'} in .env`,
      smartAccountAddress,
    };
  }

  const paymasterUrl = getPaymasterUrlForChain(chainId);
  if (mode === 'sponsored' && !paymasterUrl) {
    return {
      ok: false,
      code: 'AA_PAYMASTER_MISSING',
      mode,
      chainId,
      message: `AA_GAS_MODE is sponsored but paymaster URL is not configured for chain ${chainId}`,
      requiredAction: getPaymasterRequiredAction(chainId),
      smartAccountAddress,
    };
  }

  const sponsorshipEnabled = mode !== 'prefund' && !!paymasterUrl;
  if (sponsorshipEnabled) {
    return {
      ok: true,
      code: 'AA_OK_SPONSORED',
      mode,
      chainId,
      message: 'Sponsorship path configured (bundler + paymaster)',
      smartAccountAddress,
    };
  }

  if (!smartAccountAddress) {
    if (!requireSmartAccount) {
      return {
        ok: true,
        code: 'AA_PREFUND_CHECK_DEFERRED',
        mode,
        chainId,
        message: 'Smart account address is not available yet; prefund check is deferred until session is created',
        requiredAction: 'Run preflight again with smartAccountAddress after creating Biconomy session',
      };
    }
    return {
      ok: false,
      code: 'AA_PREFUND_UNKNOWN_SMART_ACCOUNT',
      mode,
      chainId,
      message: 'Smart account address is missing, cannot verify native prefund requirement',
      requiredAction: 'Provide smartAccountAddress from Biconomy session creation before enabling tracking',
    };
  }

  try {
    const provider = new JsonRpcProvider(rpcUrl);
    const nativeBalance = await provider.getBalance(smartAccountAddress);
    if (nativeBalance <= 0n) {
      return {
        ok: false,
        code: 'AA_PREFUND_REQUIRED',
        mode,
        chainId,
        message: `AA21 risk: smart account ${smartAccountAddress} has zero native balance`,
        requiredAction: 'Fund smart account with native token for gas or configure paymaster sponsorship',
        smartAccountAddress,
        nativeBalanceWei: nativeBalance.toString(),
      };
    }
    return {
      ok: true,
      code: 'AA_OK_PREFUND',
      mode,
      chainId,
      message: `Prefund mode ready; smart account has native balance (${nativeBalance.toString()} wei)`,
      smartAccountAddress,
      nativeBalanceWei: nativeBalance.toString(),
    };
  } catch (err) {
    return {
      ok: false,
      code: 'AA_PREFLIGHT_RPC_ERROR',
      mode,
      chainId,
      message: `Failed to verify smart account prefund balance: ${err instanceof Error ? err.message : String(err)}`,
      requiredAction: 'Check RPC URL availability for selected chain',
      smartAccountAddress,
    };
  }
}

function getFallbackTokenDecimals(symbol?: string): number | null {
  if (!symbol) return null;
  return FALLBACK_DECIMALS_BY_SYMBOL[symbol.toUpperCase()] ?? null;
}

function toPoolKey(chainId: number, token0: string, token1: string, fee: number): string {
  return `${chainId}:${token0.toLowerCase()}:${token1.toLowerCase()}:${fee}`;
}

function toJsonInput(value: unknown): Prisma.InputJsonValue {
  const parsed = typeof value === 'string' ? JSON.parse(value) : value;
  return parsed as Prisma.InputJsonValue;
}

async function getWalletStrategiesMapped(walletAddress: string, includeInactive: boolean): Promise<StrategyListItem[]> {
  const wallet = await prisma.wallet.findFirst({
    where: { address: { equals: walletAddress, mode: 'insensitive' } },
    include: {
      strategies: {
        where: includeInactive ? undefined : { active: true },
        include: {
          pool: { include: { network: { select: { chainId: true, name: true, nonfungiblePositionManagerAddress: true, swapRouterAddress: true, rpcUrl: true } } } },
          positions: { orderBy: { createdAt: 'desc' }, take: 1 },
          snapshots: { orderBy: { createdAt: 'desc' }, take: 1 },
        },
        orderBy: { createdAt: 'desc' },
      },
    },
  });
  if (!wallet) return [];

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
              chainId: k.chainId,
              poolAddress: k.poolAddress,
            })),
          },
        })
      : [];
  const priceByKey = new Map(prices.map((p) => [`${p.chainId}:${p.poolAddress}`, p.price]));

  return wallet.strategies.map((s) => {
    const pos = s.positions[0];
    const snap = s.snapshots[0];
    const depositValue = pos?.depositValue != null ? Number(pos.depositValue) : null;
    const price = priceByKey.get(`${s.pool.network.chainId}:${s.pool.poolAddress}`);
    const currentPrice = price != null ? Number(price) : null;
    const amount0 = pos?.amount0 != null ? Number(pos.amount0) : null;
    const amount1 = pos?.amount1 != null ? Number(pos.amount1) : null;
    const estimatedPositionValue =
      currentPrice != null && amount0 != null && amount1 != null ? amount0 * currentPrice + amount1 : null;
    const positionValue =
      snap?.positionValue != null
        ? Number(snap.positionValue)
        : estimatedPositionValue;
    const fees =
      snap?.fees != null
        ? Number(snap.fees)
        : positionValue != null
        ? 0
        : null;
    const strategyPnl =
      depositValue != null && positionValue != null && fees != null
        ? positionValue + fees - depositValue
        : null;

    let holdBenchmark: number | null = null;
    let pureIl: number | null = null;
    let netVsHold: number | null = null;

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
  });
}

async function scanSupportedOpenPositions(walletAddress: string): Promise<SupportedOpenPosition[]> {
  const pools = await prisma.pool.findMany({
    include: {
      network: {
        select: {
          chainId: true,
          name: true,
          rpcUrl: true,
          nonfungiblePositionManagerAddress: true,
          swapRouterAddress: true,
        },
      },
    },
  });

  const poolByKey = new Map<string, typeof pools[number]>();
  for (const pool of pools) {
    poolByKey.set(
      toPoolKey(pool.network.chainId, pool.token0Address, pool.token1Address, pool.feeBps),
      pool
    );
    poolByKey.set(
      toPoolKey(pool.network.chainId, pool.token1Address, pool.token0Address, pool.feeBps),
      pool
    );
  }

  const networkByChain = new Map<number, typeof pools[number]['network']>();
  for (const pool of pools) {
    if (!networkByChain.has(pool.network.chainId)) {
      networkByChain.set(pool.network.chainId, pool.network);
    }
  }

  const scanned: SupportedOpenPosition[] = [];
  const poolPriceRows =
    pools.length > 0
      ? await prisma.poolPrice.findMany({
          where: {
            OR: pools.map((p) => ({ chainId: p.network.chainId, poolAddress: p.poolAddress })),
          },
        })
      : [];
  const poolPriceByKey = new Map(
    poolPriceRows.map((row) => [`${row.chainId}:${row.poolAddress.toLowerCase()}`, row.price != null ? Number(row.price) : null])
  );

  for (const network of networkByChain.values()) {
    try {
      const provider = new JsonRpcProvider(network.rpcUrl);
      const npmReader = new Contract(network.nonfungiblePositionManagerAddress, [
        'function decreaseLiquidity((uint256 tokenId, uint128 liquidity, uint256 amount0Min, uint256 amount1Min, uint256 deadline) params) external payable returns (uint256 amount0, uint256 amount1)',
        'function collect((uint256 tokenId, address recipient, uint128 amount0Max, uint128 amount1Max) params) external payable returns (uint256 amount0, uint256 amount1)',
      ], provider);
      const ownerSigner = new VoidSigner(walletAddress, provider);
      const npmAsOwner = npmReader.connect(ownerSigner) as any;
      const decimalsCache = new Map<string, number>();

      const tokenIds = await getOwnerPositionTokenIds(
        provider,
        network.nonfungiblePositionManagerAddress,
        walletAddress
      );
      for (const tokenId of tokenIds) {
        const position = await getPosition(provider, network.nonfungiblePositionManagerAddress, tokenId);
        if (!position) continue;
        // Show only truly open positions: liquidity must still be in the position.
        if (position.liquidity <= BigInt(0)) continue;
        const pool = poolByKey.get(
          toPoolKey(network.chainId, position.token0, position.token1, position.fee)
        );
        if (!pool) continue;

        const poolPriceKey = `${pool.network.chainId}:${pool.poolAddress.toLowerCase()}`;
        const currentPrice = poolPriceByKey.get(poolPriceKey) ?? null;

        const token0Key = `${network.chainId}:${pool.token0Address.toLowerCase()}`;
        const token1Key = `${network.chainId}:${pool.token1Address.toLowerCase()}`;
        let token0Decimals = decimalsCache.get(token0Key);
        let token1Decimals = decimalsCache.get(token1Key);
        if (token0Decimals == null) {
          try {
            const erc20 = new Contract(pool.token0Address, ERC20_DECIMALS_ABI, provider);
            token0Decimals = Number(await erc20.decimals());
            decimalsCache.set(token0Key, token0Decimals);
          } catch {
            token0Decimals = getFallbackTokenDecimals(pool.token0Symbol) ?? 18;
          }
        }
        if (token1Decimals == null) {
          try {
            const erc20 = new Contract(pool.token1Address, ERC20_DECIMALS_ABI, provider);
            token1Decimals = Number(await erc20.decimals());
            decimalsCache.set(token1Key, token1Decimals);
          } catch {
            token1Decimals = getFallbackTokenDecimals(pool.token1Symbol) ?? 18;
          }
        }
        const decimalsAdjustment = Math.pow(10, token0Decimals - token1Decimals);
        const lowerPrice = tickToPrice(position.tickLower) * decimalsAdjustment;
        const upperPrice = tickToPrice(position.tickUpper) * decimalsAdjustment;

        let estimatedPositionValue: number | null = null;
        let estimatedFeesValue: number | null = null;
        try {
          const deadline = Math.floor(Date.now() / 1000) + 1200;
          const [principal0Raw, principal1Raw] = await npmAsOwner.decreaseLiquidity.staticCall({
            tokenId,
            liquidity: position.liquidity,
            amount0Min: BigInt(0),
            amount1Min: BigInt(0),
            deadline,
          });
          const [fees0Raw, fees1Raw] = await npmAsOwner.collect.staticCall({
            tokenId,
            recipient: walletAddress,
            amount0Max: MAX_UINT128,
            amount1Max: MAX_UINT128,
          });

          const principal0 = Number(principal0Raw) / 10 ** token0Decimals;
          const principal1 = Number(principal1Raw) / 10 ** token1Decimals;
          const fees0 = Number(fees0Raw) / 10 ** token0Decimals;
          const fees1 = Number(fees1Raw) / 10 ** token1Decimals;
          if (currentPrice != null) {
            estimatedPositionValue = principal0 * currentPrice + principal1;
            estimatedFeesValue = fees0 * currentPrice + fees1;
          }
        } catch (err) {
          server.log.debug({ err, chainId: network.chainId, tokenId: tokenId.toString() }, 'Could not estimate value/fees for open position');
        }

        scanned.push({
          chainId: network.chainId,
          tokenId: tokenId.toString(),
          lowerTick: position.tickLower,
          upperTick: position.tickUpper,
          fee: position.fee,
          currentPrice,
          lowerPrice,
          upperPrice,
          estimatedPositionValue,
          estimatedFeesValue,
          pool: {
            id: pool.id,
            poolAddress: pool.poolAddress,
            token0Address: pool.token0Address,
            token1Address: pool.token1Address,
            token0Symbol: pool.token0Symbol,
            token1Symbol: pool.token1Symbol,
            feeBps: pool.feeBps,
            tickSpacing: pool.tickSpacing,
            network: {
              chainId: pool.network.chainId,
              name: pool.network.name,
              rpcUrl: pool.network.rpcUrl,
              nonfungiblePositionManagerAddress: pool.network.nonfungiblePositionManagerAddress,
              swapRouterAddress: pool.network.swapRouterAddress,
            },
          },
        });
      }
    } catch (err) {
      server.log.warn({ err, chainId: network.chainId }, 'Failed to scan open positions for network');
    }
  }
  return scanned;
}

async function saveBiconomySessionForWallet(args: {
  walletId: string;
  fallbackWalletAddress: string;
  smartAccountAddress?: string;
  sessionData?: unknown;
  signersData?: unknown;
}): Promise<void> {
  const { walletId, fallbackWalletAddress, smartAccountAddress, sessionData, signersData } = args;
  if (sessionData == null && signersData == null && smartAccountAddress == null) return;

  const updateData: {
    biconomySessionData?: Prisma.InputJsonValue;
    biconomySignersData?: Prisma.InputJsonValue;
    smartAccountAddress?: string;
  } = {};
  if (sessionData != null) updateData.biconomySessionData = toJsonInput(sessionData);
  if (signersData != null) updateData.biconomySignersData = toJsonInput(signersData);
  if (smartAccountAddress != null) updateData.smartAccountAddress = smartAccountAddress;

  await prisma.wallet.update({
    where: { id: walletId },
    data: updateData,
  });

  const accountAddress = (smartAccountAddress ?? fallbackWalletAddress).toLowerCase();
  const basePath = process.env.BICONOMY_SESSION_STORAGE_PATH ?? './sessionStorageData';
  const fs = await import('fs');
  const path = await import('path');
  const dir = path.resolve(basePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  if (sessionData != null) {
    fs.writeFileSync(
      path.join(dir, `${accountAddress}_sessions.json`),
      typeof sessionData === 'string' ? sessionData : JSON.stringify(sessionData),
      'utf8'
    );
  }
  if (signersData != null) {
    fs.writeFileSync(
      path.join(dir, `${accountAddress}_signers.json`),
      typeof signersData === 'string' ? signersData : JSON.stringify(signersData),
      'utf8'
    );
  }
}

server.get('/', async () => ({
  service: 'Balancer LP API',
  message: 'Use /api/* for API endpoints and /health for health checks.',
  docs: 'Only /api/* and /health are used by the Mini App; 404 on other paths is expected.',
}));

server.get('/health', async () => ({ ok: true }));

/** GET /api/config — public config for Mini App (e.g. Biconomy bundler URL per chain). */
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

server.post<{
  Body: { chainId: number; walletAddress?: string; smartAccountAddress?: string; requireSmartAccount?: boolean };
}>('/api/aa/preflight', async (req, reply) => {
  const { chainId, walletAddress, smartAccountAddress, requireSmartAccount = false } = req.body;
  if (!Number.isInteger(chainId)) {
    return reply.status(400).send({ error: 'chainId must be an integer' });
  }
  const network = await prisma.network.findUnique({
    where: { chainId },
    select: { rpcUrl: true },
  });
  if (!network) {
    return reply.status(404).send({ error: `Unsupported chainId ${chainId}` });
  }

  let resolvedSmartAccountAddress = smartAccountAddress;
  if (!resolvedSmartAccountAddress && walletAddress) {
    const wallet = await prisma.wallet.findFirst({
      where: { address: { equals: walletAddress, mode: 'insensitive' } },
      select: { smartAccountAddress: true },
    });
    resolvedSmartAccountAddress = wallet?.smartAccountAddress ?? undefined;
  }

  const preflight = await runAAPreflight({
    chainId,
    rpcUrl: network.rpcUrl,
    smartAccountAddress: resolvedSmartAccountAddress,
    requireSmartAccount,
  });
  if (!preflight.ok) {
    return reply.status(400).send({
      error: preflight.message,
      code: preflight.code,
      requiredAction: preflight.requiredAction,
      mode: preflight.mode,
      chainId: preflight.chainId,
      smartAccountAddress: preflight.smartAccountAddress,
      nativeBalanceWei: preflight.nativeBalanceWei,
    });
  }
  return reply.send(preflight);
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
  const positions = await getWalletStrategiesMapped(walletAddress, false);
  return reply.send(positions);
});

server.get<{ Querystring: { wallet: string } }>('/api/positions/open', async (req, reply) => {
  const walletAddress = req.query.wallet;
  if (!walletAddress) {
    return reply.status(400).send({ error: 'Query wallet is required' });
  }

  const strategies = await getWalletStrategiesMapped(walletAddress, true);
  const scannedOpenPositions = await scanSupportedOpenPositions(walletAddress);

  const strategyByTokenKey = new Map<string, StrategyListItem>();
  for (const strategy of strategies) {
    const tokenId = strategy.latestPosition?.tokenId;
    const chainId = strategy.pool?.network?.chainId;
    if (!tokenId || chainId == null) continue;
    const key = `${chainId}:${String(tokenId)}`;
    const existing = strategyByTokenKey.get(key);
    if (!existing) {
      strategyByTokenKey.set(key, strategy);
      continue;
    }
    if (!existing.active && strategy.active) {
      strategyByTokenKey.set(key, strategy);
      continue;
    }
    if (strategy.createdAt > existing.createdAt) {
      strategyByTokenKey.set(key, strategy);
    }
  }

  const tracked: Array<{
    trackingState: 'tracked';
    chainId: number;
    tokenId: string;
    lowerTick: number;
    upperTick: number;
    currentPrice: number | null;
    lowerPrice: number;
    upperPrice: number;
    estimatedPositionValue: number | null;
    estimatedFeesValue: number | null;
    pool: SupportedOpenPosition['pool'];
    strategy: StrategyListItem;
  }> = [];
  const untracked: Array<{
    trackingState: 'untracked';
    chainId: number;
    tokenId: string;
    lowerTick: number;
    upperTick: number;
    currentPrice: number | null;
    lowerPrice: number;
    upperPrice: number;
    estimatedPositionValue: number | null;
    estimatedFeesValue: number | null;
    pool: SupportedOpenPosition['pool'];
    strategy: StrategyListItem | null;
  }> = [];

  for (const openPosition of scannedOpenPositions) {
    const strategy = strategyByTokenKey.get(`${openPosition.chainId}:${openPosition.tokenId}`) ?? null;
    if (strategy?.active) {
      tracked.push({
        trackingState: 'tracked',
        chainId: openPosition.chainId,
        tokenId: openPosition.tokenId,
        lowerTick: openPosition.lowerTick,
        upperTick: openPosition.upperTick,
        currentPrice: openPosition.currentPrice,
        lowerPrice: openPosition.lowerPrice,
        upperPrice: openPosition.upperPrice,
        estimatedPositionValue: openPosition.estimatedPositionValue,
        estimatedFeesValue: openPosition.estimatedFeesValue,
        pool: openPosition.pool,
        strategy,
      });
    } else {
      untracked.push({
        trackingState: 'untracked',
        chainId: openPosition.chainId,
        tokenId: openPosition.tokenId,
        lowerTick: openPosition.lowerTick,
        upperTick: openPosition.upperTick,
        currentPrice: openPosition.currentPrice,
        lowerPrice: openPosition.lowerPrice,
        upperPrice: openPosition.upperPrice,
        estimatedPositionValue: openPosition.estimatedPositionValue,
        estimatedFeesValue: openPosition.estimatedFeesValue,
        pool: openPosition.pool,
        strategy,
      });
    }
  }

  tracked.sort((a, b) => b.strategy.createdAt.getTime() - a.strategy.createdAt.getTime());
  untracked.sort((a, b) => {
    if (a.chainId !== b.chainId) return a.chainId - b.chainId;
    return a.tokenId.localeCompare(b.tokenId, undefined, { numeric: true });
  });

  return reply.send({
    tracked,
    untracked,
    total: tracked.length + untracked.length,
  });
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
        biconomySessionData?: Prisma.InputJsonValue;
        biconomySignersData?: Prisma.InputJsonValue;
      } = {};
      if (authMessage != null) updatePayload.authMessage = authMessage;
      if (authSignature != null) updatePayload.authSignature = authSignature;
      if (sessionData != null) {
        updatePayload.biconomySessionData = toJsonInput(sessionData);
      }
      if (signersData != null) {
        updatePayload.biconomySignersData = toJsonInput(signersData);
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
      biconomySessionData?: Prisma.InputJsonValue;
      biconomySignersData?: Prisma.InputJsonValue;
    } = {};
    if (authMessage != null) updateData.authMessage = authMessage;
    if (authSignature != null) updateData.authSignature = authSignature;
    if (sessionData != null) {
      updateData.biconomySessionData = toJsonInput(sessionData);
    }
    if (signersData != null) {
      updateData.biconomySignersData = toJsonInput(signersData);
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
  Body: {
    walletAddress: string;
    chainId: number;
    tokenId: string;
    strategyType?: string;
    rangePercent?: number;
    tickRangeHalf?: number;
    swapShareBps?: number;
    sessionData?: unknown;
    signersData?: unknown;
    smartAccountAddress?: string;
  };
}>(
  '/api/strategy/enable-tracking',
  { preHandler: [optionalTelegramInitDataHook] },
  async (req, reply) => {
    const {
      walletAddress,
      chainId,
      tokenId,
      strategyType = 'swap_middle',
      rangePercent = 1,
      tickRangeHalf = 3,
      swapShareBps,
      sessionData,
      signersData,
      smartAccountAddress,
    } = req.body;
    if (!walletAddress || !tokenId || chainId == null) {
      return reply.status(400).send({ error: 'walletAddress, chainId and tokenId are required' });
    }
    if (!Number.isInteger(chainId)) {
      return reply.status(400).send({ error: 'chainId must be an integer' });
    }
    if (swapShareBps != null && (!Number.isInteger(swapShareBps) || swapShareBps < 0 || swapShareBps > 10_000)) {
      return reply.status(400).send({ error: 'swapShareBps must be an integer between 0 and 10000 (basis points)' });
    }
    if (!STRATEGY_TYPES.includes(strategyType as any)) {
      return reply.status(400).send({ error: 'strategyType must be one of: simple, swap_middle, avoid_il' });
    }
    if ((rangePercent == null || rangePercent <= 0) && (tickRangeHalf == null || tickRangeHalf < 1)) {
      return reply.status(400).send({ error: 'Either positive rangePercent or tickRangeHalf (>= 1) is required' });
    }

    const scanned = await scanSupportedOpenPositions(walletAddress);
    const openPosition = scanned.find((p) => p.chainId === chainId && p.tokenId === String(tokenId));
    if (!openPosition) {
      return reply.status(404).send({ error: 'Open position not found in supported pools for this wallet' });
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
        wallet = await prisma.wallet.update({ where: { id: wallet.id }, data: { userId: user.id } });
      }
    }

    const hasInlineSessionPayload = sessionData != null || signersData != null || smartAccountAddress != null;
    const hasExistingSession = wallet.biconomySessionData != null || wallet.biconomySignersData != null;
    if (!hasInlineSessionPayload && !hasExistingSession) {
      return reply.status(400).send({
        error: 'Biconomy session is required. Pass sessionData/signersData or create session in Mini App first.',
      });
    }

    const existingStrategy = await prisma.strategy.findFirst({
      where: {
        walletId: wallet.id,
        pool: { network: { chainId } },
        positions: { some: { tokenId: String(tokenId) } },
      },
      include: {
        positions: {
          where: { tokenId: String(tokenId) },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const strategy =
      existingStrategy != null
        ? await prisma.strategy.update({
            where: { id: existingStrategy.id },
            data: {
              active: true,
              executionType: 'biconomy',
              strategyType,
              rangePercent: rangePercent > 0 ? rangePercent : 1,
              tickRangeHalf: tickRangeHalf != null && tickRangeHalf >= 1 ? tickRangeHalf : undefined,
              swapShareBps: swapShareBps != null ? swapShareBps : undefined,
            },
          })
        : await prisma.strategy.create({
            data: {
              walletId: wallet.id,
              poolId: openPosition.pool.id,
              strategyType,
              rangePercent: rangePercent > 0 ? rangePercent : 1,
              tickRangeHalf: tickRangeHalf != null && tickRangeHalf >= 1 ? tickRangeHalf : undefined,
              executionType: 'biconomy',
              swapShareBps: swapShareBps != null ? swapShareBps : undefined,
              active: true,
            },
          });

    const hasPosition = await prisma.position.findFirst({
      where: { strategyId: strategy.id, tokenId: String(tokenId) },
      select: { id: true },
    });
    if (!hasPosition) {
      await prisma.position.create({
        data: {
          strategyId: strategy.id,
          tokenId: String(tokenId),
          lowerTick: openPosition.lowerTick,
          upperTick: openPosition.upperTick,
        },
      });
    }

    try {
      await saveBiconomySessionForWallet({
        walletId: wallet.id,
        fallbackWalletAddress: wallet.address,
        smartAccountAddress,
        sessionData,
        signersData,
      });
    } catch (err) {
      server.log.error({ err, walletId: wallet.id }, 'Failed to save Biconomy session while enabling tracking');
      return reply.status(500).send({ error: 'Failed to save session data for execution worker' });
    }

    const preflight = await runAAPreflight({
      chainId,
      rpcUrl: openPosition.pool.network.rpcUrl,
      smartAccountAddress: smartAccountAddress ?? wallet.smartAccountAddress ?? undefined,
      requireSmartAccount: true,
    });
    if (!preflight.ok) {
      return reply.status(400).send({
        error: preflight.message,
        code: preflight.code,
        requiredAction: preflight.requiredAction,
        mode: preflight.mode,
        chainId: preflight.chainId,
        smartAccountAddress: preflight.smartAccountAddress,
        nativeBalanceWei: preflight.nativeBalanceWei,
      });
    }

    return reply.send({
      ok: true,
      strategyId: strategy.id,
      message: 'Tracking enabled and delegation session is ready for autonomous rebalancing',
    });
  }
);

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
      include: {
        wallet: true,
        positions: { take: 1 },
        pool: { include: { network: { select: { chainId: true, rpcUrl: true } } } },
      },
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
        await saveBiconomySessionForWallet({
          walletId: strategy.walletId,
          fallbackWalletAddress: strategy.wallet.address,
          smartAccountAddress: smartAccountAddress ?? strategy.wallet.smartAccountAddress ?? undefined,
          sessionData,
          signersData,
        });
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

    const preflight = await runAAPreflight({
      chainId: strategy.pool.network.chainId,
      rpcUrl: strategy.pool.network.rpcUrl,
      smartAccountAddress: smartAccountAddress ?? strategy.wallet.smartAccountAddress ?? undefined,
      requireSmartAccount: true,
    });
    if (!preflight.ok) {
      return reply.status(400).send({
        error: preflight.message,
        code: preflight.code,
        requiredAction: preflight.requiredAction,
        mode: preflight.mode,
        chainId: preflight.chainId,
        smartAccountAddress: preflight.smartAccountAddress,
        nativeBalanceWei: preflight.nativeBalanceWei,
      });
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
