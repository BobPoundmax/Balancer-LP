import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@prisma/client', () => {
  class PrismaClientMock {
    pool = {
      findUnique: vi.fn(),
    };
    wallet = {
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    };
    user = {
      findUnique: vi.fn(),
      create: vi.fn(),
    };
    strategy = {
      create: vi.fn(),
    };
  }

  return { PrismaClient: PrismaClientMock as unknown as typeof import('@prisma/client').PrismaClient };
});

vi.mock('./queues.js', () => {
  return {
    addMintFirstPositionJob: vi.fn(async () => ({ id: 'job-1' })),
    waitForJobToFinish: vi.fn(async () => {}),
    addRebalanceJob: vi.fn(async () => 'job-2'),
    addStrategyCheckJob: vi.fn(async () => 'job-3'),
  };
});

import { server } from './index.js';

describe('API /api/strategy/create', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns 400 when required fields are missing', async () => {
    const res = await server.inject({
      method: 'POST',
      url: '/api/strategy/create',
      payload: {},
    });

    expect(res.statusCode).toBe(400);
    const body = res.json() as { error: string };
    expect(body.error).toContain('walletAddress, poolId, rangePercent, strategyType are required');
  });

  it('returns 400 when strategyType is invalid', async () => {
    const res = await server.inject({
      method: 'POST',
      url: '/api/strategy/create',
      payload: {
        walletAddress: '0xwallet',
        poolId: 'pool-1',
        rangePercent: 10,
        strategyType: 'invalid',
      },
    });

    expect(res.statusCode).toBe(400);
    const body = res.json() as { error: string };
    expect(body.error).toContain('strategyType must be one of');
  });
});

