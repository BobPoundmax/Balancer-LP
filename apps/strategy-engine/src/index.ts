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
import { addRebalanceJob } from './queues.js';

const CRON_INTERVAL_MS = 10 * 60 * 1000; // 10 min
const SNAPSHOT_INTERVAL_MS = 60 * 60 * 1000; // 1 hour — periodic snapshots for future charts

function inRange(price: number, lowerPrice: number, upperPrice: number): boolean {
  return price >= lowerPrice && price <= upperPrice;
}

function distanceToBoundary(price: number, lowerPrice: number, upperPrice: number): number {
  if (price <= lowerPrice) return Math.abs(price - lowerPrice) / lowerPrice;
  if (price >= upperPrice) return Math.abs(price - upperPrice) / upperPrice;
  return 0;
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
    include: { positions: { orderBy: { createdAt: 'desc' }, take: 1 } },
  });
  let written = 0;
  for (const strategy of strategies) {
    const position = strategy.positions[0];
    if (!position) continue;
    await prisma.snapshot.create({
      data: {
        strategyId: strategy.id,
        positionId: position.id,
        depositValue: position.depositValue,
        positionValue: null,
        fees: null,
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
