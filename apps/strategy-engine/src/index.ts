/**
 * Strategy Engine — cron every 10 min; check positions vs latest price; enqueue rebalance jobs.
 * Rule: rebalance if price outside range and distance from nearest boundary > 0.5 * λ.
 * Optional: periodic snapshots for charts (hourly).
 */

import path from 'path';
import { fileURLToPath } from 'url';
import { config } from 'dotenv';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
config({ path: path.join(path.resolve(__dirname, '..', '..', '..'), '.env') });
import { PrismaClient } from 'api/prisma';
import { tickToPrice } from '@balancer-lp/shared';
import { getPosition } from '@balancer-lp/blockchain';
import { Contract, JsonRpcProvider, VoidSigner } from 'ethers';
import { addRebalanceJob } from './queues.js';

const CRON_INTERVAL_MS = 10 * 60 * 1000; // 10 min
const SNAPSHOT_INTERVAL_MS = 60 * 60 * 1000; // 1 hour — periodic snapshots for future charts
const MAX_UINT128 = (BigInt(1) << BigInt(128)) - BigInt(1);
const ERC20_DECIMALS_ABI = ['function decimals() view returns (uint8)'] as const;
const FALLBACK_DECIMALS_BY_SYMBOL: Record<string, number> = {
  USDC: 6,
  USDT: 6,
  WETH: 18,
  ETH: 18,
  WBTC: 8,
};

function inRange(price: number, lowerPrice: number, upperPrice: number): boolean {
  return price >= lowerPrice && price <= upperPrice;
}

function distanceToBoundary(price: number, lowerPrice: number, upperPrice: number): number {
  if (price <= lowerPrice) return Math.abs(price - lowerPrice) / lowerPrice;
  if (price >= upperPrice) return Math.abs(price - upperPrice) / upperPrice;
  return 0;
}

function fallbackDecimals(symbol?: string | null): number {
  if (!symbol) return 18;
  return FALLBACK_DECIMALS_BY_SYMBOL[symbol.trim().toUpperCase()] ?? 18;
}

async function resolveTokenDecimals(
  provider: JsonRpcProvider,
  tokenAddress: string,
  tokenSymbol?: string | null
): Promise<number> {
  try {
    const erc20 = new Contract(tokenAddress, ERC20_DECIMALS_ABI, provider);
    return Number(await erc20.decimals());
  } catch {
    return fallbackDecimals(tokenSymbol);
  }
}

async function runStrategyChecks(prisma: PrismaClient): Promise<void> {
  const strategies = await prisma.strategy.findMany({
    where: { active: true },
    include: {
      pool: { include: { network: true } },
      positions: { orderBy: { createdAt: 'desc' }, take: 1 },
    },
  });

  let enqueued = 0;

  for (const strategy of strategies) {
    const position = strategy.positions[0];
    if (!position) continue;

    const chainId = strategy.pool.network.chainId;
    const poolAddress = strategy.pool.poolAddress;
    const priceRow = await prisma.poolPrice.findUnique({
      where: { chainId_poolAddress: { chainId, poolAddress } },
    });
    if (!priceRow?.price) continue;

    const currentPrice = Number(priceRow.price);
    const lowerPrice = tickToPrice(position.lowerTick);
    const upperPrice = tickToPrice(position.upperTick);

    if (inRange(currentPrice, lowerPrice, upperPrice)) continue;

    const lambda = Number(strategy.rangePercent) / 100;
    const triggerThreshold = 0.5 * lambda;
    const distance = distanceToBoundary(currentPrice, lowerPrice, upperPrice);
    if (distance <= triggerThreshold) continue;

    const existingJob = await prisma.rebalanceJob.findFirst({
      where: {
        strategyId: strategy.id,
        positionId: position.id,
        status: { in: ['pending', 'processing'] },
      },
      select: { id: true },
      orderBy: { createdAt: 'desc' },
    });
    if (existingJob) continue;

    await prisma.rebalanceJob.create({
      data: {
        strategyId: strategy.id,
        positionId: position.id,
        reason: 'price_outside_range',
        status: 'pending',
      },
    });
    await addRebalanceJob(strategy.id, position.id, 'price_outside_range');
    enqueued++;
  }

  if (enqueued > 0) {
    console.log(`[Strategy Engine] Enqueued ${enqueued} rebalance job(s).`);
  }
}

/** Periodic snapshots for future charts: one Snapshot per strategy with latest position (depositValue; positionValue/fees optional). */
async function runPeriodicSnapshots(prisma: PrismaClient): Promise<void> {
  const strategies = await prisma.strategy.findMany({
    where: { active: true },
    include: {
      wallet: { select: { address: true, smartAccountAddress: true } },
      pool: {
        include: {
          network: {
            select: {
              chainId: true,
              rpcUrl: true,
              nonfungiblePositionManagerAddress: true,
            },
          },
        },
      },
      positions: { orderBy: { createdAt: 'desc' }, take: 1 },
    },
  });
  let written = 0;
  for (const strategy of strategies) {
    const position = strategy.positions[0];
    if (!position) continue;
    const poolPrice = await prisma.poolPrice.findUnique({
      where: {
        chainId_poolAddress: {
          chainId: strategy.pool.network.chainId,
          poolAddress: strategy.pool.poolAddress,
        },
      },
    });
    if (poolPrice?.price == null) {
      console.log(
        `[Strategy Engine] Snapshot skipped for strategy=${strategy.id}: missing pool price`
      );
      continue;
    }

    const currentPrice = Number(poolPrice.price);
    let positionValue: number | null = null;
    let fees: number | null = null;
    try {
      const provider = new JsonRpcProvider(strategy.pool.network.rpcUrl);
      const tokenId = BigInt(position.tokenId);
      const chainPosition = await getPosition(
        provider,
        strategy.pool.network.nonfungiblePositionManagerAddress,
        tokenId
      );
      if (chainPosition?.liquidity && chainPosition.liquidity > 0n) {
        const [token0Decimals, token1Decimals] = await Promise.all([
          resolveTokenDecimals(provider, strategy.pool.token0Address, strategy.pool.token0Symbol),
          resolveTokenDecimals(provider, strategy.pool.token1Address, strategy.pool.token1Symbol),
        ]);
        const npmReader = new Contract(
          strategy.pool.network.nonfungiblePositionManagerAddress,
          [
            'function decreaseLiquidity((uint256 tokenId, uint128 liquidity, uint256 amount0Min, uint256 amount1Min, uint256 deadline) params) external payable returns (uint256 amount0, uint256 amount1)',
            'function collect((uint256 tokenId, address recipient, uint128 amount0Max, uint128 amount1Max) params) external payable returns (uint256 amount0, uint256 amount1)',
          ],
          provider
        );
        const recipient = strategy.wallet.smartAccountAddress ?? strategy.wallet.address;
        const ownerSigner = new VoidSigner(recipient, provider);
        const npmAsOwner = npmReader.connect(ownerSigner) as any;
        const deadline = Math.floor(Date.now() / 1000) + 1200;
        const [principal0Raw, principal1Raw] = await npmAsOwner.decreaseLiquidity.staticCall({
          tokenId,
          liquidity: chainPosition.liquidity,
          amount0Min: BigInt(0),
          amount1Min: BigInt(0),
          deadline,
        });
        const [fees0Raw, fees1Raw] = await npmAsOwner.collect.staticCall({
          tokenId,
          recipient,
          amount0Max: MAX_UINT128,
          amount1Max: MAX_UINT128,
        });
        const principal0 = Number(principal0Raw) / 10 ** token0Decimals;
        const principal1 = Number(principal1Raw) / 10 ** token1Decimals;
        const fees0 = Number(fees0Raw) / 10 ** token0Decimals;
        const fees1 = Number(fees1Raw) / 10 ** token1Decimals;
        positionValue = principal0 * currentPrice + principal1;
        fees = fees0 * currentPrice + fees1;
      }
    } catch (err) {
      console.warn(
        `[Strategy Engine] Snapshot on-chain estimate failed strategy=${strategy.id} position=${position.id}: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    // Safe fallback when on-chain estimate is unavailable: derive principal value from stored position amounts.
    if (positionValue == null) {
      const amount0 = position.amount0 != null ? Number(position.amount0) : null;
      const amount1 = position.amount1 != null ? Number(position.amount1) : null;
      if (amount0 == null || amount1 == null) {
        console.log(
          `[Strategy Engine] Snapshot skipped for strategy=${strategy.id}: missing amount0/amount1 fallback`
        );
        continue;
      }
      positionValue = amount0 * currentPrice + amount1;
      fees = 0;
    }

    await prisma.snapshot.create({
      data: {
        strategyId: strategy.id,
        positionId: position.id,
        depositValue: position.depositValue,
        positionValue: String(positionValue),
        fees: String(fees ?? 0),
      },
    });
    written++;
  }
  if (written > 0) {
    console.log(`[Strategy Engine] Wrote ${written} snapshot(s) for charts.`);
  }
}

async function main(): Promise<void> {
  const prisma = new PrismaClient();

  const run = async () => {
    try {
      await runStrategyChecks(prisma);
    } catch (err) {
      console.error('[Strategy Engine] Run error:', err);
    }
  };

  await run();
  setInterval(run, CRON_INTERVAL_MS);
  console.log(`[Strategy Engine] Started; strategy check every ${CRON_INTERVAL_MS / 60000} min.`);

  const runSnapshots = async () => {
    try {
      await runPeriodicSnapshots(prisma);
    } catch (err) {
      console.error('[Strategy Engine] Snapshot run error:', err);
    }
  };
  setTimeout(runSnapshots, 0);
  setInterval(runSnapshots, SNAPSHOT_INTERVAL_MS);
  console.log(`[Strategy Engine] Periodic snapshots every ${SNAPSHOT_INTERVAL_MS / 3600000} h.`);
}

main().catch((err) => {
  console.error('[Strategy Engine] Fatal:', err);
  process.exit(1);
});
