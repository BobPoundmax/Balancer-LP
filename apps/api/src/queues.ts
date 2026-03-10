import { Job, Queue, QueueEvents } from 'bullmq';

const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
const u = new URL(redisUrl);
const connection = {
  host: u.hostname,
  port: parseInt(u.port || '6379', 10),
  maxRetriesPerRequest: null,
};

export const LP_QUEUE_NAME = 'lp-jobs';

export const lpQueue = new Queue(LP_QUEUE_NAME, {
  connection,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 60_000 },
    removeOnComplete: { count: 1000 },
    removeOnFail: { count: 5000 },
  },
});

export type MintFirstPositionJobData = {
  type: 'mint_first_position';
  strategyId: string;
  /** Token amounts in wei for initial mint (used for batched approve + mint). */
  amount0Desired?: string;
  amount1Desired?: string;
};

export type RebalanceJobData = {
  type: 'rebalance';
  strategyId: string;
  positionId: string;
  reason?: string;
};

export type ClaimFeesJobData = {
  type: 'claim_fees';
  strategyId: string;
  positionId: string;
};

export type ClosePositionJobData = {
  type: 'close_position';
  strategyId: string;
  positionId: string;
};

export type StrategyCheckJobData = {
  type: 'strategy_check';
  strategyId: string;
};

export type LPJobData =
  | MintFirstPositionJobData
  | RebalanceJobData
  | ClaimFeesJobData
  | ClosePositionJobData
  | StrategyCheckJobData;

export async function addMintFirstPositionJob(
  strategyId: string,
  amount0Desired?: string,
  amount1Desired?: string
): Promise<Job> {
  const job = await lpQueue.add('mint_first_position', {
    type: 'mint_first_position',
    strategyId,
    amount0Desired: amount0Desired ?? undefined,
    amount1Desired: amount1Desired ?? undefined,
  });
  return job;
}

/**
 * Wait for a job to complete or fail. Resolves when completed, rejects on fail or timeout.
 */
export function waitForJobToFinish(jobId: string, timeoutMs: number): Promise<void> {
  const queueEvents = new QueueEvents(LP_QUEUE_NAME, { connection });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Job ${jobId} did not finish within ${timeoutMs}ms`));
    }, timeoutMs);
    const onCompleted = ({ jobId: id }: { jobId: string }) => {
      if (id === jobId) {
        cleanup();
        resolve();
      }
    };
    const onFailed = ({ jobId: id }: { jobId: string }) => {
      if (id === jobId) {
        cleanup();
        reject(new Error(`Job ${jobId} failed`));
      }
    };
    const cleanup = () => {
      clearTimeout(timer);
      queueEvents.off('completed', onCompleted);
      queueEvents.off('failed', onFailed);
      void queueEvents.close();
    };
    queueEvents.on('completed', onCompleted);
    queueEvents.on('failed', onFailed);
  });
}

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

export async function addClaimFeesJob(strategyId: string, positionId: string): Promise<string> {
  const job = await lpQueue.add('claim_fees', {
    type: 'claim_fees',
    strategyId,
    positionId,
  });
  return job.id ?? '';
}

export async function addClosePositionJob(strategyId: string, positionId: string): Promise<string> {
  const job = await lpQueue.add('close_position', {
    type: 'close_position',
    strategyId,
    positionId,
  });
  return job.id ?? '';
}

export async function addStrategyCheckJob(strategyId: string): Promise<string> {
  const job = await lpQueue.add('strategy_check', { type: 'strategy_check', strategyId });
  return job.id ?? '';
}
