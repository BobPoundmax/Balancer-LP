/**
 * Price Engine — cron every 10 min, fetch slot0 per (chain_id, pool_address), write to pool_prices table.
 */

import path from 'path';
import { fileURLToPath } from 'url';
import { config } from 'dotenv';

// Load .env from monorepo root (works even when npm runs from apps/price-engine)
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..', '..', '..');
config({ path: path.join(rootDir, '.env') });

import { PrismaClient } from 'api/prisma';
import { JsonRpcProvider } from 'ethers';
import { getPoolPrice } from '@balancer-lp/blockchain';

const CRON_INTERVAL_MS = 10 * 60 * 1000; // 10 minutes

/** Token symbol -> decimals (WETH/ETH=18, WBTC=8, USDC=6) */
const DECIMALS_BY_SYMBOL: Record<string, number> = {
  WETH: 18,
  ETH: 18,
  WBTC: 8,
  BTC: 8,
  USDC: 6,
};

function getDecimals(symbol: string): number {
  const decimals = DECIMALS_BY_SYMBOL[symbol.toUpperCase()];
  if (decimals != null) return decimals;
  return 18; // fallback for unknown tokens
}

async function runPriceUpdate(prisma: PrismaClient): Promise<void> {
  const pools = await prisma.pool.findMany({
    include: { network: true },
  });

  if (pools.length === 0) {
    console.log('[Price Engine] No pools in DB, skipping run.');
    return;
  }

  // One provider per chain (by rpcUrl)
  const providersByChainId = new Map<number, JsonRpcProvider>();
  for (const pool of pools) {
    const { chainId, rpcUrl } = pool.network;
    if (!providersByChainId.has(chainId)) {
      providersByChainId.set(chainId, new JsonRpcProvider(rpcUrl));
    }
  }

  let updated = 0;
  let failed = 0;

  for (const pool of pools) {
    const provider = providersByChainId.get(pool.network.chainId)!;
    const decimals0 = getDecimals(pool.token0Symbol);
    const decimals1 = getDecimals(pool.token1Symbol);

    try {
      const { slot0, price } = await getPoolPrice(
        provider,
        pool.poolAddress,
        decimals0,
        decimals1
      );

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
          price,
          tick: slot0.tick,
          updatedAt: new Date(),
        },
        update: {
          price,
          tick: slot0.tick,
          updatedAt: new Date(),
        },
      });
      updated++;
    } catch (err) {
      failed++;
      console.error(
        `[Price Engine] Failed to fetch price for pool ${pool.poolAddress} (chain ${pool.network.chainId}):`,
        err
      );
    }
  }

  console.log(
    `[Price Engine] Run complete: ${updated} updated, ${failed} failed (total ${pools.length} pools).`
  );
}

async function main(): Promise<void> {
  const prisma = new PrismaClient();

  const run = async () => {
    try {
      await runPriceUpdate(prisma);
    } catch (err) {
      console.error('[Price Engine] Run error:', err);
    }
  };

  // Run once on start, then every 10 min
  await run();
  setInterval(run, CRON_INTERVAL_MS);

  console.log(`[Price Engine] Started; next run in ${CRON_INTERVAL_MS / 60000} min.`);
}

main().catch((err) => {
  console.error('[Price Engine] Fatal:', err);
  process.exit(1);
});
