/**
 * Strategy Engine — cron every 10 min; check positions vs latest price; enqueue rebalance jobs.
 * Rule: rebalance if price outside range and distance from nearest boundary > 0.5 * λ.
 */

import 'dotenv/config';
import { PrismaClient } from 'api/prisma';
import { tickToPrice } from '@balancer-lp/shared';
import { addRebalanceJob } from './queues.js';

const CRON_INTERVAL_MS = 10 * 60 * 1000; // 10 min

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

  // Optional: write snapshots hourly for metrics (see plan §14). For MVP, API uses position.depositValue and latest snapshot if any.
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
  console.log(`[Strategy Engine] Started; next run in ${CRON_INTERVAL_MS / 60000} min.`);
}

main().catch((err) => {
  console.error('[Strategy Engine] Fatal:', err);
  process.exit(1);
});
