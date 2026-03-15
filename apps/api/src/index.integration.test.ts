/**
 * API integration tests — real PostgreSQL and Redis, no mocks.
 * Run with: npm run test:integration (requires DATABASE_URL and REDIS_URL; run db:migrate and db:seed first).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { server, prisma } from './index.js';
import { lpQueue } from './queues.js';

const hasIntegrationEnv =
  !!process.env.DATABASE_URL?.trim() && !!process.env.REDIS_URL?.trim();

describe.skipIf(!hasIntegrationEnv)('API integration', () => {
    let seedPoolChainId: number;
    let seedPoolAddress: string;

    beforeAll(async () => {
      let pool = await prisma.pool.findFirst({
        include: { network: true },
      });
      if (!pool) {
        const network = await prisma.network.create({
          data: {
            chainId: 42161,
            name: 'Arbitrum',
            rpcUrl: 'https://arb1.arbitrum.io/rpc',
            factoryAddress: '0x1F98431c8aD98523631AE4a59f267346ea31F984',
            nonfungiblePositionManagerAddress: '0xC36442b4a4522E871399CD717aBDD847Ab11FE88',
            swapRouterAddress: '0xE592427A0AEce92De3Edee1F18E0157C05861564',
          },
        });
        pool = await prisma.pool.create({
          data: {
            networkId: network.id,
            poolAddress: '0x' + 'a'.repeat(40),
            token0Symbol: 'WETH',
            token1Symbol: 'USDC',
            token0Address: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1',
            token1Address: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
            feeBps: 3000,
            tickSpacing: 60,
          },
          include: { network: true },
        });
      }
      seedPoolChainId = pool.network.chainId;
      seedPoolAddress = pool.poolAddress;

      await prisma.poolPrice.upsert({
        where: {
          chainId_poolAddress: { chainId: seedPoolChainId, poolAddress: seedPoolAddress },
        },
        create: {
          chainId: seedPoolChainId,
          poolAddress: seedPoolAddress,
          price: 2000,
          tick: 200000,
        },
        update: {
          price: 2000,
          tick: 200000,
        },
      });
    });

    afterAll(async () => {
      await server.close();
      await prisma.$disconnect();
    });

    describe('GET /', () => {
      it('returns 200 and service info', async () => {
        const res = await server.inject({ method: 'GET', url: '/' });
        expect(res.statusCode).toBe(200);
        const body = res.json() as { service?: string };
        expect(body.service).toBe('Balancer LP API');
      });
    });

    describe('GET /health', () => {
      it('returns 200 and ok: true', async () => {
        const res = await server.inject({ method: 'GET', url: '/health' });
        expect(res.statusCode).toBe(200);
        expect((res.json() as { ok: boolean }).ok).toBe(true);
      });
    });

    describe('GET /api/networks', () => {
      it('returns 200 and array with chainId and name', async () => {
        const res = await server.inject({ method: 'GET', url: '/api/networks' });
        expect(res.statusCode).toBe(200);
        const body = res.json() as { chainId: number; name: string }[];
        expect(Array.isArray(body)).toBe(true);
        expect(body.length).toBeGreaterThanOrEqual(1);
        expect(body[0]).toHaveProperty('chainId');
        expect(body[0]).toHaveProperty('name');
      });
    });

    describe('GET /api/pools', () => {
      it('returns 200 and array of pools', async () => {
        const res = await server.inject({ method: 'GET', url: '/api/pools' });
        expect(res.statusCode).toBe(200);
        const body = res.json() as unknown[];
        expect(Array.isArray(body)).toBe(true);
        expect(body.length).toBeGreaterThanOrEqual(1);
      });

      it('filters by chainId when provided', async () => {
        const res = await server.inject({
          method: 'GET',
          url: `/api/pools?chainId=${seedPoolChainId}`,
        });
        expect(res.statusCode).toBe(200);
        const body = res.json() as { network?: { chainId: number } }[];
        expect(Array.isArray(body)).toBe(true);
        body.forEach((p) => expect(p.network?.chainId).toBe(seedPoolChainId));
      });

      it('filters by feeTier when provided', async () => {
        const res = await server.inject({
          method: 'GET',
          url: '/api/pools?feeTier=3000',
        });
        expect(res.statusCode).toBe(200);
        const body = res.json() as { feeBps: number }[];
        expect(Array.isArray(body)).toBe(true);
        body.forEach((p) => expect(p.feeBps).toBe(3000));
      });
    });

    describe('GET /api/pool/price', () => {
      it('returns 400 when chainId missing', async () => {
        const res = await server.inject({
          method: 'GET',
          url: `/api/pool/price?poolAddress=${seedPoolAddress}`,
        });
        expect(res.statusCode).toBe(400);
        expect((res.json() as { error?: string }).error).toContain('chainId');
      });

      it('returns 400 when poolAddress missing', async () => {
        const res = await server.inject({
          method: 'GET',
          url: `/api/pool/price?chainId=${seedPoolChainId}`,
        });
        expect(res.statusCode).toBe(400);
        expect((res.json() as { error?: string }).error).toContain('poolAddress');
      });

      it('returns 404 when no price for pool', async () => {
        const res = await server.inject({
          method: 'GET',
          url: `/api/pool/price?chainId=99999&poolAddress=0x${'b'.repeat(40)}`,
        });
        expect(res.statusCode).toBe(404);
        expect((res.json() as { error?: string }).error).toContain('Price not found');
      });

      it('returns 200 with price and tick when PoolPrice exists', async () => {
        const res = await server.inject({
          method: 'GET',
          url: `/api/pool/price?chainId=${seedPoolChainId}&poolAddress=${encodeURIComponent(seedPoolAddress)}`,
        });
        expect(res.statusCode).toBe(200);
        const body = res.json() as { price: number | null; tick: number | null };
        expect(body).toHaveProperty('price');
        expect(body).toHaveProperty('tick');
        expect(body.price).toBe(2000);
        expect(body.tick).toBe(200000);
      });
    });

    describe('GET /api/positions', () => {
      it('returns 200 and array (empty for unknown wallet)', async () => {
        const res = await server.inject({
          method: 'GET',
          url: '/api/positions?wallet=0x' + 'c'.repeat(40),
        });
        expect(res.statusCode).toBe(200);
        const body = res.json() as unknown[];
        expect(Array.isArray(body)).toBe(true);
        expect(body.length).toBe(0);
      });

      it('returns 400 when wallet missing', async () => {
        const res = await server.inject({
          method: 'GET',
          url: '/api/positions',
        });
        expect(res.statusCode).toBe(400);
        expect((res.json() as { error?: string }).error).toContain('wallet');
      });
    });

    describe('POST /api/strategy/create', () => {
      const testWallet = '0x' + 'd'.repeat(40);
      let createdStrategyId: string | null = null;
      let createdWalletId: string | null = null;

      afterEach(async () => {
        if (createdStrategyId) {
          await prisma.strategy.delete({ where: { id: createdStrategyId } }).catch(() => {});
          createdStrategyId = null;
        }
        if (createdWalletId) {
          await prisma.wallet.delete({ where: { id: createdWalletId } }).catch(() => {});
          createdWalletId = null;
        }
      });

      it('returns 201 with strategy; creates Strategy and Wallet; mint job is enqueued only after delegate', async () => {
        const pool = await prisma.pool.findFirst();
        expect(pool).toBeTruthy();

        const res = await server.inject({
          method: 'POST',
          url: '/api/strategy/create',
          payload: {
            walletAddress: testWallet,
            poolId: pool!.id,
            rangePercent: 10,
            strategyType: 'simple',
            amount0Desired: '1000000000000000000',
            amount1Desired: '2000000000',
          },
        });

        expect(res.statusCode).toBe(201);
        const body = res.json() as { strategy: { id: string }; jobId: string | null; positionCreated: boolean };
        expect(body.strategy).toBeDefined();
        expect(body.strategy.id).toBeDefined();
        expect(body.jobId).toBeNull();
        expect(body.positionCreated).toBe(false);
        createdStrategyId = body.strategy.id;

        const strategy = await prisma.strategy.findUnique({
          where: { id: body.strategy.id },
          include: { wallet: true },
        });
        expect(strategy).toBeTruthy();
        expect(strategy!.wallet.address).toBe(testWallet);
        createdWalletId = strategy!.wallet.id;
      });
    });

    describe('POST /api/strategy/check', () => {
      it('returns 400 when strategyId missing', async () => {
        const res = await server.inject({
          method: 'POST',
          url: '/api/strategy/check',
          payload: {},
        });
        expect(res.statusCode).toBe(400);
        expect((res.json() as { error?: string }).error).toContain('strategyId');
      });

      it('returns 404 for non-existent strategy', async () => {
        const res = await server.inject({
          method: 'POST',
          url: '/api/strategy/check',
          payload: { strategyId: 'non-existent-cuid' },
        });
        expect(res.statusCode).toBe(404);
        expect((res.json() as { error?: string }).error).toContain('Strategy not found');
      });

      it('returns 200 with jobId and strategy_check job in queue', async () => {
        const pool = await prisma.pool.findFirst();
        const wallet = await prisma.wallet.create({
          data: { address: '0x' + 'e'.repeat(40) },
        });
        const strategy = await prisma.strategy.create({
          data: {
            walletId: wallet.id,
            poolId: pool!.id,
            rangePercent: 10,
            strategyType: 'simple',
            executionType: 'biconomy',
          },
        });

        const res = await server.inject({
          method: 'POST',
          url: '/api/strategy/check',
          payload: { strategyId: strategy.id },
        });

        expect(res.statusCode).toBe(200);
        const body = res.json() as { jobId: string };
        expect(body.jobId).toBeDefined();

        const job = await lpQueue.getJob(body.jobId);
        expect(job).toBeTruthy();
        expect(job!.name).toBe('strategy_check');

        await prisma.strategy.delete({ where: { id: strategy.id } });
        await prisma.wallet.delete({ where: { id: wallet.id } });
      });
    });

    describe('POST /api/strategy/rebalance', () => {
      it('returns 400 when strategyId missing', async () => {
        const res = await server.inject({
          method: 'POST',
          url: '/api/strategy/rebalance',
          payload: {},
        });
        expect(res.statusCode).toBe(400);
      });

      it('returns 404 for non-existent strategy', async () => {
        const res = await server.inject({
          method: 'POST',
          url: '/api/strategy/rebalance',
          payload: { strategyId: 'non-existent-cuid' },
        });
        expect(res.statusCode).toBe(404);
      });

      it('returns 200 with jobId and rebalance job for strategy with position', async () => {
        const pool = await prisma.pool.findFirst();
        const wallet = await prisma.wallet.create({
          data: { address: '0x' + 'f'.repeat(40) },
        });
        const strategy = await prisma.strategy.create({
          data: {
            walletId: wallet.id,
            poolId: pool!.id,
            rangePercent: 10,
            strategyType: 'simple',
            executionType: 'biconomy',
          },
        });
        const position = await prisma.position.create({
          data: {
            strategyId: strategy.id,
            tokenId: '1',
            lowerTick: 200000 - 6000,
            upperTick: 200000 + 6000,
          },
        });

        const res = await server.inject({
          method: 'POST',
          url: '/api/strategy/rebalance',
          payload: { strategyId: strategy.id, positionId: position.id },
        });

        expect(res.statusCode).toBe(200);
        const body = res.json() as { jobId: string };
        expect(body.jobId).toBeDefined();

        const job = await lpQueue.getJob(body.jobId);
        expect(job).toBeTruthy();
        expect(job!.name).toBe('rebalance');

        await prisma.position.delete({ where: { id: position.id } });
        await prisma.strategy.delete({ where: { id: strategy.id } });
        await prisma.wallet.delete({ where: { id: wallet.id } });
      });
    });

    describe('POST /api/strategy/:strategyId/delegate', () => {
      it('returns 404 for non-existent strategy', async () => {
        const res = await server.inject({
          method: 'POST',
          url: '/api/strategy/non-existent-cuid/delegate',
          payload: {},
        });
        expect(res.statusCode).toBe(404);
      });

      it('returns 200 for existing strategy (no Telegram check)', async () => {
        const pool = await prisma.pool.findFirst();
        const wallet = await prisma.wallet.create({
          data: { address: '0x' + '9'.repeat(40) },
        });
        const strategy = await prisma.strategy.create({
          data: {
            walletId: wallet.id,
            poolId: pool!.id,
            rangePercent: 10,
            strategyType: 'simple',
            executionType: 'biconomy',
          },
        });

        const res = await server.inject({
          method: 'POST',
          url: `/api/strategy/${strategy.id}/delegate`,
          payload: {},
        });

        expect(res.statusCode).toBe(200);
        expect((res.json() as { ok: boolean }).ok).toBe(true);

        await prisma.strategy.delete({ where: { id: strategy.id } });
        await prisma.wallet.delete({ where: { id: wallet.id } });
      });

      it('enqueues mint_first_position job when delegate is called with session and amounts', async () => {
        const pool = await prisma.pool.findFirst();
        const wallet = await prisma.wallet.create({
          data: { address: '0x' + 'a'.repeat(40) },
        });
        const strategy = await prisma.strategy.create({
          data: {
            walletId: wallet.id,
            poolId: pool!.id,
            rangePercent: 10,
            strategyType: 'simple',
            executionType: 'biconomy',
          },
        });

        const res = await server.inject({
          method: 'POST',
          url: `/api/strategy/${strategy.id}/delegate`,
          payload: {
            sessionData: { valid: true },
            signersData: {},
            smartAccountAddress: '0x24a089c54A49e7d7CEd14Ba85530762478f7a6A2',
            amount0Desired: '1000000000000000000',
            amount1Desired: '2000000000',
          },
        });

        expect(res.statusCode).toBe(200);
        const jobs = await lpQueue.getJobs(['waiting', 'active']);
        const mintJob = jobs.find((j) => j.name === 'mint_first_position' && (j.data as { strategyId: string }).strategyId === strategy.id);
        expect(mintJob).toBeDefined();
        expect((mintJob!.data as { amount0Desired: string }).amount0Desired).toBe('1000000000000000000');
        expect((mintJob!.data as { amount1Desired: string }).amount1Desired).toBe('2000000000');

        await prisma.strategy.delete({ where: { id: strategy.id } });
        await prisma.wallet.delete({ where: { id: wallet.id } });
      });
    });
  }
);
