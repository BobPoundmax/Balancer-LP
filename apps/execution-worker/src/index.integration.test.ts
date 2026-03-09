/**
 * Execution worker integration test: process one mint_first_position job with stub execution provider.
 * Run with: npm run test:integration (requires DATABASE_URL and REDIS_URL; run db:migrate and db:seed first).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Job } from 'bullmq';
import { PrismaClient } from 'api/prisma';
import { StubExecutionProvider } from './ExecutionProvider.js';

vi.mock('./BiconomyExecutionProvider.js', () => ({
  createBiconomyOrStubProvider: () => new StubExecutionProvider(),
}));

import { processMintFirstPosition } from './index.js';

const NPM_FOR_MOCK = '0xC36442b4a4522E871399CD717aBDD847Ab11FE88';
const FAKE_TOKEN_ID = 12345;

vi.mock('ethers', async (importOriginal) => {
  const actual = (await importOriginal()) as typeof import('ethers');
  return {
    ...actual,
    JsonRpcProvider: class MockJsonRpcProvider {
      async waitForTransaction() {
        return {
          logs: [
            {
              address: NPM_FOR_MOCK,
              topics: [
                '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
                '0x0000000000000000000000000000000000000000000000000000000000000000',
                '0x0000000000000000000000000000000000000000000000000000000000000000',
                '0x' + FAKE_TOKEN_ID.toString(16).padStart(64, '0'),
              ],
            },
          ],
        };
      }
    },
  };
});

const hasIntegrationEnv =
  !!process.env.DATABASE_URL?.trim() && !!process.env.REDIS_URL?.trim();

describe.skipIf(!hasIntegrationEnv)(
  'Execution worker (mint_first_position with stub)',
  () => {
    const prisma = new PrismaClient();
    let strategyId: string;

    beforeAll(async () => {
      let pool = await prisma.pool.findFirst({
        where: {
          network: {
            nonfungiblePositionManagerAddress: NPM_FOR_MOCK,
          },
        },
        include: { network: true },
      });
      if (!pool) {
        const network = await prisma.network.create({
          data: {
            chainId: 42161,
            name: 'Arbitrum',
            rpcUrl: 'https://arb1.arbitrum.io/rpc',
            factoryAddress: '0x1F98431c8aD98523631AE4a59f267346ea31F984',
            nonfungiblePositionManagerAddress: NPM_FOR_MOCK,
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

      await prisma.poolPrice.upsert({
        where: {
          chainId_poolAddress: {
            chainId: pool.network.chainId,
            poolAddress: pool.poolAddress,
          },
        },
        create: {
          chainId: pool.network.chainId,
          poolAddress: pool.poolAddress,
          price: 2000,
          tick: 200000,
        },
        update: { price: 2000, tick: 200000 },
      });

      const wallet = await prisma.wallet.create({
        data: { address: '0x' + 'e'.repeat(40) },
      });
      const strategy = await prisma.strategy.create({
        data: {
          walletId: wallet.id,
          poolId: pool.id,
          rangePercent: 10,
          strategyType: 'simple',
          executionType: 'biconomy',
        },
      });
      strategyId = strategy.id;
    });

    afterAll(async () => {
      if (strategyId) {
        await prisma.position.deleteMany({ where: { strategyId } });
        await prisma.strategy.delete({ where: { id: strategyId } });
        const w = await prisma.wallet.findFirst({
          where: { address: { equals: '0x' + 'e'.repeat(40), mode: 'insensitive' } },
        });
        if (w) await prisma.wallet.delete({ where: { id: w.id } });
      }
      await prisma.$disconnect();
    });

    it('processes mint_first_position job with stub provider and creates Position in DB', async () => {
      const job = {
        id: 'test-job-1',
        data: {
          type: 'mint_first_position',
          strategyId,
          amount0Desired: '1000000000000000000',
          amount1Desired: '2000000000',
        },
      } as unknown as Job;

      await processMintFirstPosition(job, strategyId);

      const position = await prisma.position.findFirst({
        where: { strategyId },
      });
      expect(position).toBeTruthy();
      expect(position!.tokenId).toBe(String(FAKE_TOKEN_ID));
      expect(position!.strategyId).toBe(strategyId);
    });
  }
);
