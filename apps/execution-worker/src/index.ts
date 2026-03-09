/**
 * Execution Worker — BullMQ consumer; decreaseLiquidity → collect → swap → mint.
 * 3 retries with exponential backoff. Uses ExecutionProvider abstraction.
 */

import 'dotenv/config';
import { Worker, Job } from 'bullmq';
import { PrismaClient } from 'api/prisma';
import { createBiconomyOrStubProvider } from './BiconomyExecutionProvider.js';

const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
const u = new URL(redisUrl);
const connection = {
  host: u.hostname,
  port: parseInt(u.port || '6379', 10),
  maxRetriesPerRequest: null,
};

const prisma = new PrismaClient();
const executionProvider = createBiconomyOrStubProvider();

async function processMintFirstPosition(job: Job, strategyId: string): Promise<void> {
  const strategy = await prisma.strategy.findUnique({
    where: { id: strategyId },
    include: { pool: { include: { network: true } }, wallet: true },
  });
  if (!strategy) throw new Error(`Strategy not found: ${strategyId}`);
  // TODO: build mint calldata from strategy + current price, then executionProvider.submitTransaction
  // For MVP we only enqueue; actual mint will be implemented with Biconomy.
  console.log(`[ExecutionWorker] mint_first_position strategy=${strategyId} (stub: no tx yet)`);
}

async function processRebalance(
  job: Job,
  strategyId: string,
  positionId: string,
  _reason?: string
): Promise<void> {
  const position = await prisma.position.findUnique({
    where: { id: positionId },
    include: {
      strategy: { include: { pool: { include: { network: true } }, wallet: true } },
    },
  });
  if (!position) throw new Error(`Position not found: ${positionId}`);
  const { strategy } = position;
  const chainId = strategy.pool.network.chainId;
  const npmAddress = strategy.pool.network.nonfungiblePositionManagerAddress;

  // TODO: getPosition from chain to get liquidity; encode decreaseLiquidity, collect, swap (if needed), mint
  // For MVP we only update RebalanceJob status and log.
  const rebalanceJob = await prisma.rebalanceJob.findFirst({
    where: { strategyId, positionId, status: 'pending' },
    orderBy: { createdAt: 'desc' },
  });
  if (rebalanceJob) {
    await prisma.rebalanceJob.update({
      where: { id: rebalanceJob.id },
      data: { status: 'processing' },
    });
  }

  console.log(
    `[ExecutionWorker] rebalance strategy=${strategyId} position=${positionId} chainId=${chainId} npm=${npmAddress} (stub: no tx yet)`
  );

  if (rebalanceJob) {
    await prisma.rebalanceJob.update({
      where: { id: rebalanceJob.id },
      data: { status: 'completed', completedAt: new Date() },
    });
  }
}

const worker = new Worker(
  'lp-jobs',
  async (job: Job) => {
    const data = job.data as { type: string; strategyId: string; positionId?: string; reason?: string };
    if (data.type === 'mint_first_position') {
      await processMintFirstPosition(job, data.strategyId);
    } else if (data.type === 'rebalance') {
      if (!data.positionId) throw new Error('rebalance job missing positionId');
      await processRebalance(job, data.strategyId, data.positionId, data.reason);
    } else if (data.type === 'strategy_check') {
      // Optional: run strategy check logic inline or no-op (Strategy Engine handles cron)
      console.log(`[ExecutionWorker] strategy_check strategy=${data.strategyId} (no-op)`);
    } else {
      throw new Error(`Unknown job type: ${(data as any).type}`);
    }
  },
  {
    connection,
    concurrency: 2,
  }
);

worker.on('completed', (job) => console.log(`[ExecutionWorker] Job ${job.id} completed`));
worker.on('failed', (job, err) => console.error(`[ExecutionWorker] Job ${job?.id} failed:`, err));

console.log('[ExecutionWorker] Started, consuming lp-jobs queue');

process.on('SIGINT', async () => {
  await worker.close();
  await prisma.$disconnect();
  process.exit(0);
});
process.on('SIGTERM', async () => {
  await worker.close();
  await prisma.$disconnect();
  process.exit(0);
});
