/**
 * Execution Worker — BullMQ consumer; decreaseLiquidity → collect → mint.
 * Builds real NPM calldata from strategy + price; calls executionProvider.submitTransaction.
 * 3 retries with exponential backoff.
 */

import path from 'path';
import { fileURLToPath } from 'url';
import { config } from 'dotenv';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
config({ path: path.join(path.resolve(__dirname, '..', '..', '..'), '.env') });
import { Worker, Job } from 'bullmq';
import { Contract, JsonRpcProvider, formatUnits } from 'ethers';
import { PrismaClient } from 'api/prisma';
import { createBiconomyOrStubProvider } from './BiconomyExecutionProvider.js';
import { AAGasPrefundRequiredError } from './BiconomyExecutionProvider.js';
import { encodeApprove, encodeExactInputSingle, getSqrtPriceLimitForSwap } from '@balancer-lp/blockchain';
import { getTicksFromTickCount } from '@balancer-lp/shared';
import {
  getPosition,
  buildDecreaseLiquidityCalldata,
  buildCollectCalldata,
  buildMintCalldata,
  computeNewTicks,
  computeNewTicksForRebalance,
  parseCollectAmountsFromReceipt,
  parseMintTokenIdFromReceipt,
  getTokenBalances,
  classifyHoldingSide,
  type RebalanceContext,
} from './rebalanceBuilder.js';
import { notifyTelegram } from './telegramNotify.js';

const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
const u = new URL(redisUrl);
const connection = {
  host: u.hostname,
  port: parseInt(u.port || '6379', 10),
  maxRetriesPerRequest: null,
};

const prisma = new PrismaClient();
const ERC20_DECIMALS_ABI = ['function decimals() view returns (uint8)'] as const;
const FALLBACK_DECIMALS_BY_SYMBOL: Record<string, number> = {
  USDC: 6,
  USDT: 6,
  WETH: 18,
  ETH: 18,
  WBTC: 8,
};

function normalizeSymbol(symbol?: string | null): string | null {
  if (!symbol) return null;
  return symbol.trim().toUpperCase();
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
    const symbol = normalizeSymbol(tokenSymbol);
    if (symbol && FALLBACK_DECIMALS_BY_SYMBOL[symbol] != null) {
      return FALLBACK_DECIMALS_BY_SYMBOL[symbol];
    }
    return 18;
  }
}

async function buildPositionMetrics(args: {
  provider: JsonRpcProvider;
  token0Address: string;
  token1Address: string;
  token0Symbol?: string | null;
  token1Symbol?: string | null;
  amount0Wei: bigint;
  amount1Wei: bigint;
  currentPrice: number;
}): Promise<{ amount0: string; amount1: string; depositValue: string | null }> {
  const {
    provider,
    token0Address,
    token1Address,
    token0Symbol,
    token1Symbol,
    amount0Wei,
    amount1Wei,
    currentPrice,
  } = args;
  const [token0Decimals, token1Decimals] = await Promise.all([
    resolveTokenDecimals(provider, token0Address, token0Symbol),
    resolveTokenDecimals(provider, token1Address, token1Symbol),
  ]);
  const amount0 = formatUnits(amount0Wei, token0Decimals);
  const amount1 = formatUnits(amount1Wei, token1Decimals);
  const amount0Num = Number(amount0);
  const amount1Num = Number(amount1);
  const depositValue =
    Number.isFinite(amount0Num) && Number.isFinite(amount1Num) && Number.isFinite(currentPrice)
      ? String(amount0Num * currentPrice + amount1Num)
      : null;
  return { amount0, amount1, depositValue };
}

function toUserFacingWorkerError(err: unknown): string {
  if (err instanceof AAGasPrefundRequiredError) {
    return (
      `Smart account needs native gas on chain ${err.chainId}. ` +
      `Fund ${err.smartAccountAddress} or configure paymaster sponsorship.`
    );
  }
  if (err instanceof Error) return err.message;
  return String(err);
}

async function getSessionFromDb(
  accountAddress: string,
  chainId: number
): Promise<{ sessionData: unknown; signersData: unknown } | null> {
  const addr = accountAddress.toLowerCase();
  const wallet = await prisma.wallet.findFirst({
    where: {
      OR: [
        { address: { equals: addr, mode: 'insensitive' } },
        { smartAccountAddress: { equals: addr, mode: 'insensitive' } },
      ],
    },
    select: { id: true, biconomySessionData: true, biconomySignersData: true },
  });
  if (!wallet) return null;
  const chainSession = await prisma.walletSession.findUnique({
    where: { walletId_chainId: { walletId: wallet.id, chainId } },
  });
  if (chainSession && (chainSession.biconomySessionData != null || chainSession.biconomySignersData != null)) {
    return {
      sessionData: chainSession.biconomySessionData ?? undefined,
      signersData: chainSession.biconomySignersData ?? undefined,
    };
  }
  if (wallet.biconomySessionData != null || wallet.biconomySignersData != null) {
    return {
      sessionData: wallet.biconomySessionData ?? undefined,
      signersData: wallet.biconomySignersData ?? undefined,
    };
  }
  return null;
}

const executionProvider = createBiconomyOrStubProvider({ getSessionFromDb });

export async function processMintFirstPosition(job: Job, strategyId: string): Promise<void> {
  const strategy = await prisma.strategy.findUnique({
    where: { id: strategyId },
    include: { pool: { include: { network: true } }, wallet: { include: { user: true } } },
  });
  if (!strategy) throw new Error(`Strategy not found: ${strategyId}`);

  const pool = strategy.pool;
  const network = pool.network;
  const recipient = strategy.wallet.smartAccountAddress ?? strategy.wallet.address;
  const sessionFromDb = await getSessionFromDb(recipient, network.chainId);
  if (!sessionFromDb?.sessionData && !sessionFromDb?.signersData) {
    console.warn(
      `[ExecutionWorker] mint_first_position strategy=${strategyId}: no Biconomy session in DB for account ${recipient} chainId=${network.chainId}. Complete the "Approve automated rebalancing" step in the Mini App (sign session) for this strategy so the session is saved.`
    );
  }

  const priceRow = await prisma.poolPrice.findUnique({
    where: { chainId_poolAddress: { chainId: network.chainId, poolAddress: pool.poolAddress } },
  });
  if (!priceRow?.price) {
    console.log(`[ExecutionWorker] mint_first_position strategy=${strategyId}: no pool price yet, skipping`);
    return;
  }
  const currentPrice = Number(priceRow.price);
  const currentTick = priceRow.tick;
  const tickRangeHalf = strategy.tickRangeHalf ?? null;
  const { lowerTick, upperTick } =
    tickRangeHalf != null && currentTick != null
      ? getTicksFromTickCount(currentTick, tickRangeHalf, pool.tickSpacing)
      : computeNewTicks(
          currentPrice,
          Number(strategy.rangePercent),
          pool.tickSpacing,
          strategy.strategyType
        );
  const deadline = Math.floor(Date.now() / 1000) + 1200;
  let amount0Desired = BigInt((job.data as { amount0Desired?: string }).amount0Desired ?? '0');
  let amount1Desired = BigInt((job.data as { amount1Desired?: string }).amount1Desired ?? '0');
  if (amount0Desired === 0n && amount1Desired === 0n) {
    console.log(`[ExecutionWorker] mint_first_position strategy=${strategyId}: amount0Desired/amount1Desired required in job data, skipping submit`);
    return;
  }

  const provider = new JsonRpcProvider(network.rpcUrl);
  const oneSidedBalance = amount0Desired === 0n || amount1Desired === 0n;
  const shouldSwapBeforeMint =
    pool.network.swapRouterAddress &&
    (strategy.strategyType === 'swap_middle' || (oneSidedBalance && (strategy.strategyType === 'simple' || strategy.strategyType === 'avoid_il')));
  // Optional swap before first mint: for swap_middle always consider swap; for simple/avoid_il only when one-sided (so we can convert one token to the other).
  if (shouldSwapBeforeMint) {
    const router = pool.network.swapRouterAddress;
    const swapShareBps = strategy.swapShareBps ?? 5000;
    const swapShare = BigInt(swapShareBps);
    const BPS_DENOMINATOR = 10_000n;
    try {
      const value0InToken1Wei = (amount0Desired * BigInt(Math.round(currentPrice * 1e6))) / 10n ** 18n;
      const swapToken0ForToken1 = value0InToken1Wei > amount1Desired;
      const amountIn = swapToken0ForToken1
        ? (amount0Desired * swapShare) / BPS_DENOMINATOR
        : (amount1Desired * swapShare) / BPS_DENOMINATOR;
      if (amountIn > 0n) {
        const approveData = encodeApprove(router, amountIn);
        const tokenToApprove = swapToken0ForToken1 ? pool.token0Address : pool.token1Address;
        const { txHash: approveTx } = await executionProvider.submitTransaction({
          chainId: network.chainId,
          to: tokenToApprove,
          data: approveData,
          from: recipient,
        });
        await provider.waitForTransaction(approveTx);
        const swapData = swapToken0ForToken1
          ? encodeExactInputSingle({
              tokenIn: pool.token0Address,
              tokenOut: pool.token1Address,
              fee: pool.feeBps,
              recipient,
              deadline,
              amountIn,
              amountOutMinimum: 0n,
              sqrtPriceLimitX96: getSqrtPriceLimitForSwap(true),
            }, { routerAddress: router })
          : encodeExactInputSingle({
              tokenIn: pool.token1Address,
              tokenOut: pool.token0Address,
              fee: pool.feeBps,
              recipient,
              deadline,
              amountIn,
              amountOutMinimum: 0n,
              sqrtPriceLimitX96: getSqrtPriceLimitForSwap(false),
            }, { routerAddress: router });
        const { txHash: swapTx } = await executionProvider.submitTransaction({
          chainId: network.chainId,
          to: router,
          data: swapData,
          from: recipient,
        });
        await provider.waitForTransaction(swapTx);
        const balancesAfter = await getTokenBalances(
          provider,
          pool.token0Address,
          pool.token1Address,
          recipient
        );
        amount0Desired = balancesAfter.balance0;
        amount1Desired = balancesAfter.balance1;
      }
    } catch (err) {
      console.error(
        `[ExecutionWorker] mint_first_position swap before mint failed strategy=${strategyId}:`,
        err
      );
      // Continue without swap: use original amounts.
    }
  }

  const ctx: RebalanceContext = {
    chainId: network.chainId,
    npmAddress: network.nonfungiblePositionManagerAddress,
    poolToken0: pool.token0Address,
    poolToken1: pool.token1Address,
    fee: pool.feeBps,
    tickSpacing: pool.tickSpacing,
    rangePercent: Number(strategy.rangePercent),
    strategyType: strategy.strategyType,
    recipient,
  };
  const mintData = buildMintCalldata(ctx, lowerTick, upperTick, amount0Desired, amount1Desired, deadline);

  // Batched approve + mint: one userOp does approve(token0), approve(token1), mint() so user does not sign approve in Mini App.
  // IMPORTANT: bind submitBatch to preserve `this` (BiconomyExecutionProvider instance).
  const submitBatch = executionProvider.submitBatch?.bind(executionProvider);
  let txHash: string;
  if (submitBatch) {
    const approve0 = encodeApprove(network.nonfungiblePositionManagerAddress, amount0Desired);
    const approve1 = encodeApprove(network.nonfungiblePositionManagerAddress, amount1Desired);
    const result = await submitBatch({
      chainId: network.chainId,
      from: recipient,
      transactions: [
        { to: pool.token0Address, data: approve0 },
        { to: pool.token1Address, data: approve1 },
        { to: network.nonfungiblePositionManagerAddress, data: mintData },
      ],
    });
    txHash = result.txHash;
  } else {
    const result = await executionProvider.submitTransaction({
      chainId: network.chainId,
      to: network.nonfungiblePositionManagerAddress,
      data: mintData,
      from: recipient,
    });
    txHash = result.txHash;
  }

  const receipt = await provider.waitForTransaction(txHash);
  if (!receipt) throw new Error(`Mint tx ${txHash} not mined`);
  const newTokenId = parseMintTokenIdFromReceipt(receipt, network.nonfungiblePositionManagerAddress);
  if (newTokenId === null) throw new Error(`Could not parse mint tokenId from tx ${txHash}`);
  const metrics = await buildPositionMetrics({
    provider,
    token0Address: pool.token0Address,
    token1Address: pool.token1Address,
    token0Symbol: pool.token0Symbol,
    token1Symbol: pool.token1Symbol,
    amount0Wei: amount0Desired,
    amount1Wei: amount1Desired,
    currentPrice,
  });
  await prisma.position.create({
    data: {
      strategyId: strategy.id,
      tokenId: String(newTokenId),
      lowerTick,
      upperTick,
      amount0: metrics.amount0,
      amount1: metrics.amount1,
      depositValue: metrics.depositValue,
    },
  });
  console.log(`[ExecutionWorker] mint_first_position strategy=${strategyId} new tokenId=${newTokenId} tx=${txHash}`);
  const telegramUserId = strategy.wallet.user?.telegramUserId;
  if (telegramUserId) {
    await notifyTelegram(
      telegramUserId,
      `✅ <b>Position created</b>\nStrategy ${strategyId.slice(0, 8)}…\nPool: ${strategy.pool.token0Symbol}/${strategy.pool.token1Symbol}\nTx: ${txHash}`
    );
  }
}

/**
 * Rebalance: decrease liquidity → collect (fees + all tokens) → optional swap to target proportion →
 * mint new position with new range from current price. Runs for both automatic (strategy-engine) and
 * manual (user) triggers; no "price in range" check here — manual rebalance always recreates the
 * position at current mid with swap to the right proportion when needed.
 */
async function processRebalance(
  job: Job,
  strategyId: string,
  positionId: string,
  _reason?: string
): Promise<void> {
  const position = await prisma.position.findUnique({
    where: { id: positionId },
    include: {
      strategy: {
        include: { pool: { include: { network: true } }, wallet: { include: { user: true } } },
      },
    },
  });
  if (!position) {
    console.warn(
      `[ExecutionWorker] rebalance skipped: position ${positionId} not found in DB (may have been deleted or never created). Completing job without retry.`
    );
    return;
  }

  const { strategy } = position;
  const pool = strategy.pool;
  const network = pool.network;
  const chainId = network.chainId;
  const npmAddress = network.nonfungiblePositionManagerAddress;
  const recipient = strategy.wallet.smartAccountAddress ?? strategy.wallet.address;
  const tokenId = BigInt(position.tokenId);

  const sessionFromDb = await getSessionFromDb(recipient, chainId);
  const hasSession = !!(sessionFromDb?.sessionData || sessionFromDb?.signersData);
  console.log(
    `[ExecutionWorker] rebalance start strategyId=${strategyId} positionId=${positionId} chainId=${chainId} recipient=${recipient} hasSession=${hasSession}`
  );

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

  const provider = new JsonRpcProvider(network.rpcUrl);
  const chainPosition = await getPosition(provider, npmAddress, tokenId);
  if (!chainPosition) throw new Error(`Position ${position.tokenId} not found on chain`);

  const priceRow = await prisma.poolPrice.findUnique({
    where: { chainId_poolAddress: { chainId, poolAddress: pool.poolAddress } },
  });
  if (!priceRow?.price) throw new Error(`No pool price for chain ${chainId} pool ${pool.poolAddress}`);
  const currentPrice = Number(priceRow.price);
  const deadline = Math.floor(Date.now() / 1000) + 1200;

  const ctx: RebalanceContext = {
    chainId,
    npmAddress,
    poolToken0: pool.token0Address,
    poolToken1: pool.token1Address,
    fee: pool.feeBps,
    tickSpacing: pool.tickSpacing,
    rangePercent: Number(strategy.rangePercent),
    strategyType: strategy.strategyType,
    recipient,
  };

  // 1. decreaseLiquidity
  const decreaseData = buildDecreaseLiquidityCalldata(
    tokenId,
    chainPosition.liquidity,
    deadline
  );
  const { txHash: decreaseTxHash } = await executionProvider.submitTransaction({
    chainId,
    to: npmAddress,
    data: decreaseData,
    from: recipient,
  });
  let receipt = await provider.waitForTransaction(decreaseTxHash);
  if (!receipt) throw new Error(`decreaseLiquidity tx ${decreaseTxHash} not mined`);
  console.log(`[ExecutionWorker] rebalance strategyId=${strategyId} step=decreaseLiquidity tx=${decreaseTxHash}`);

  // 2. collect
  const collectData = buildCollectCalldata(tokenId, recipient);
  const { txHash: collectTxHash } = await executionProvider.submitTransaction({
    chainId,
    to: npmAddress,
    data: collectData,
    from: recipient,
  });
  receipt = await provider.waitForTransaction(collectTxHash);
  if (!receipt) throw new Error(`collect tx ${collectTxHash} not mined`);
  console.log(`[ExecutionWorker] rebalance strategyId=${strategyId} step=collect tx=${collectTxHash}`);

  let amount0: bigint;
  let amount1: bigint;
  const collected = parseCollectAmountsFromReceipt(receipt, npmAddress, tokenId);
  if (collected) {
    amount0 = collected.amount0;
    amount1 = collected.amount1;
  } else {
    const balances = await getTokenBalances(
      provider,
      chainPosition.token0,
      chainPosition.token1,
      recipient
    );
    amount0 = balances.balance0;
    amount1 = balances.balance1;
  }

  if (amount0 === 0n && amount1 === 0n) {
    throw new Error('No tokens collected; cannot mint new position');
  }

  // Optional swap step for swap_middle: привести объём к более симметричному вокруг текущей цены.
  if (strategy.strategyType === 'swap_middle' && pool.network.swapRouterAddress) {
    console.log(`[ExecutionWorker] rebalance strategyId=${strategyId} step=swap (swap_middle) amount0=${amount0} amount1=${amount1}`);
    const router = pool.network.swapRouterAddress;
    const swapShareBps = strategy.swapShareBps ?? 5000; // default 50% if not configured
    const swapShare = BigInt(swapShareBps);
    const BPS_DENOMINATOR = 10_000n;
    // Если мы полностью в одном токене — меняем половину на другой токен.
    try {
      if (amount0 > 0n && amount1 === 0n) {
        const amountIn = (amount0 * swapShare) / BPS_DENOMINATOR;
        if (amountIn > 0n) {
          const approveData = encodeApprove(router, amountIn);
          const { txHash: approveTx } = await executionProvider.submitTransaction({
            chainId,
            to: chainPosition.token0,
            data: approveData,
            from: recipient,
          });
          await provider.waitForTransaction(approveTx);

          const swapData = encodeExactInputSingle({
            tokenIn: chainPosition.token0,
            tokenOut: chainPosition.token1,
            fee: pool.feeBps,
            recipient,
            deadline,
            amountIn,
            amountOutMinimum: 0n,
            sqrtPriceLimitX96: getSqrtPriceLimitForSwap(true),
          }, { routerAddress: router });
          const { txHash: swapTx } = await executionProvider.submitTransaction({
            chainId,
            to: router,
            data: swapData,
            from: recipient,
          });
          await provider.waitForTransaction(swapTx);
          const balancesAfter = await getTokenBalances(
            provider,
            chainPosition.token0,
            chainPosition.token1,
            recipient
          );
          amount0 = balancesAfter.balance0;
          amount1 = balancesAfter.balance1;
          console.log(`[ExecutionWorker] rebalance strategyId=${strategyId} step=swap done tx=${swapTx}`);
        }
      } else if (amount1 > 0n && amount0 === 0n) {
        const amountIn = (amount1 * swapShare) / BPS_DENOMINATOR;
        if (amountIn > 0n) {
          const approveData = encodeApprove(router, amountIn);
          const { txHash: approveTx } = await executionProvider.submitTransaction({
            chainId,
            to: chainPosition.token1,
            data: approveData,
            from: recipient,
          });
          await provider.waitForTransaction(approveTx);

          const swapData = encodeExactInputSingle({
            tokenIn: chainPosition.token1,
            tokenOut: chainPosition.token0,
            fee: pool.feeBps,
            recipient,
            deadline,
            amountIn,
            amountOutMinimum: 0n,
            sqrtPriceLimitX96: getSqrtPriceLimitForSwap(false),
          }, { routerAddress: router });
          const { txHash: swapTx } = await executionProvider.submitTransaction({
            chainId,
            to: router,
            data: swapData,
            from: recipient,
          });
          await provider.waitForTransaction(swapTx);
          const balancesAfter = await getTokenBalances(
            provider,
            chainPosition.token0,
            chainPosition.token1,
            recipient
          );
          amount0 = balancesAfter.balance0;
          amount1 = balancesAfter.balance1;
          console.log(`[ExecutionWorker] rebalance strategyId=${strategyId} step=swap done tx=${swapTx}`);
        }
      }
    } catch (err) {
      console.error(
        `[ExecutionWorker] swap_middle swap failed for strategy=${strategyId} position=${positionId}:`,
        err
      );
      // Продолжаем без свапа: используем то, что собрали.
    }
  }

  const side = classifyHoldingSide(amount0, amount1, pool.token0Symbol, pool.token1Symbol);
  const currentTick = priceRow.tick;
  const tickRangeHalf = strategy.tickRangeHalf ?? null;
  const { lowerTick, upperTick } =
    tickRangeHalf != null && currentTick != null
      ? getTicksFromTickCount(currentTick, tickRangeHalf, pool.tickSpacing)
      : computeNewTicksForRebalance(
          currentPrice,
          Number(strategy.rangePercent),
          pool.tickSpacing,
          strategy.strategyType,
          side
        );

  // 3. mint new position
  console.log(`[ExecutionWorker] rebalance strategyId=${strategyId} step=mint lowerTick=${lowerTick} upperTick=${upperTick}`);
  const mintData = buildMintCalldata(ctx, lowerTick, upperTick, amount0, amount1, deadline);
  const { txHash: mintTxHash } = await executionProvider.submitTransaction({
    chainId,
    to: npmAddress,
    data: mintData,
    from: recipient,
  });
  receipt = await provider.waitForTransaction(mintTxHash);
  if (!receipt) throw new Error(`mint tx ${mintTxHash} not mined`);
  console.log(`[ExecutionWorker] rebalance strategyId=${strategyId} step=mint tx=${mintTxHash}`);

  const newTokenId = parseMintTokenIdFromReceipt(receipt, npmAddress);
  if (newTokenId === null) throw new Error(`Could not parse mint tokenId from tx ${mintTxHash}`);
  const metrics = await buildPositionMetrics({
    provider,
    token0Address: pool.token0Address,
    token1Address: pool.token1Address,
    token0Symbol: pool.token0Symbol,
    token1Symbol: pool.token1Symbol,
    amount0Wei: amount0,
    amount1Wei: amount1,
    currentPrice,
  });

  await prisma.position.create({
    data: {
      strategyId: strategy.id,
      tokenId: String(newTokenId),
      lowerTick,
      upperTick,
      amount0: metrics.amount0,
      amount1: metrics.amount1,
      depositValue: metrics.depositValue,
    },
  });

  if (rebalanceJob) {
    await prisma.rebalanceJob.update({
      where: { id: rebalanceJob.id },
      data: {
        status: 'completed',
        completedAt: new Date(),
        txHash: mintTxHash,
      },
    });
  }

  console.log(
    `[ExecutionWorker] rebalance strategy=${strategyId} position=${positionId} newTokenId=${newTokenId} tx=${mintTxHash}`
  );
  const telegramUserId = strategy.wallet.user?.telegramUserId;
  if (telegramUserId) {
    await notifyTelegram(
      telegramUserId,
      `✅ <b>Rebalance completed</b>\nStrategy ${strategyId.slice(0, 8)}…\nNew position tokenId: ${newTokenId}\nTx: ${mintTxHash}`
    );
  }
}

const worker =
  process.env.NODE_ENV === 'test'
    ? null
    : new Worker(
  'lp-jobs',
  async (job: Job) => {
    const data = job.data as { type: string; strategyId: string; positionId?: string; reason?: string };
    if (data.type === 'mint_first_position') {
      await processMintFirstPosition(job, data.strategyId);
    } else if (data.type === 'rebalance') {
      if (!data.positionId) throw new Error('rebalance job missing positionId');
      await processRebalance(job, data.strategyId, data.positionId, data.reason);
    } else if (data.type === 'strategy_check') {
      console.log(`[ExecutionWorker] strategy_check strategy=${data.strategyId} (no-op)`);
    } else if (data.type === 'claim_fees' || data.type === 'close_position') {
      throw new Error(
        `Job type "${data.type}" is not implemented yet. Only mint_first_position and rebalance are supported.`
      );
    } else {
      throw new Error(`Unknown job type: ${(data as { type?: string }).type}`);
    }
  },
  {
    connection,
    concurrency: 2,
  }
);

if (worker) {
  worker.on('completed', (job) => console.log(`[ExecutionWorker] Job ${job.id} completed`));
  worker.on('failed', async (job, err) => {
    console.error(`[ExecutionWorker] Job ${job?.id} failed:`, err);
    if (job?.data?.type === 'rebalance' && job.data.strategyId) {
      const maybePositionId = (job.data as { positionId?: string }).positionId;
      const rebalanceJob = await prisma.rebalanceJob.findFirst({
        where: {
          strategyId: job.data.strategyId,
          ...(maybePositionId ? { positionId: maybePositionId } : {}),
          status: { in: ['pending', 'processing'] },
        },
        orderBy: { createdAt: 'desc' },
      });
      if (rebalanceJob) {
        await prisma.rebalanceJob.update({
          where: { id: rebalanceJob.id },
          data: {
            status: 'failed',
            error: toUserFacingWorkerError(err),
          },
        });
      }
    }
    if (job?.data?.strategyId) {
      const strategy = await prisma.strategy.findUnique({
        where: { id: job.data.strategyId },
        include: { wallet: { include: { user: true } }, pool: true },
      });
      const telegramUserId = strategy?.wallet?.user?.telegramUserId;
      if (telegramUserId) {
        const type = (job.data as { type?: string }).type ?? 'job';
        await notifyTelegram(
          telegramUserId,
          `❌ <b>${type === 'mint_first_position' ? 'Mint position' : 'Rebalance'} failed</b>\nStrategy ${job.data.strategyId.slice(0, 8)}…\n${toUserFacingWorkerError(err).slice(0, 200)}`
        );
      }
    }
  });
  console.log('[ExecutionWorker] Started, consuming lp-jobs queue');
}

process.on('SIGINT', async () => {
  if (worker) await worker.close();
  await prisma.$disconnect();
  process.exit(0);
});
process.on('SIGTERM', async () => {
  if (worker) await worker.close();
  await prisma.$disconnect();
  process.exit(0);
});
