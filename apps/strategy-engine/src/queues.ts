import { Queue } from 'bullmq';

const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
const u = new URL(redisUrl);
const connection = {
  host: u.hostname,
  port: parseInt(u.port || '6379', 10),
  maxRetriesPerRequest: null,
};

const lpQueue = new Queue('lp-jobs', {
  connection,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 60_000 },
    removeOnComplete: { count: 1000 },
    removeOnFail: { count: 5000 },
  },
});

export async function addRebalanceJob(
  strategyId: string,
  positionId: string,
  reason?: string
): Promise<string> {
  const job = await lpQueue.add('rebalance', {
    type: 'rebalance',
    strategyId,
    positionId,
    reason,
  });
  return job.id ?? '';
}
