/**
 * Build calldata for manual LP flows (mint, rebalance) using user wallet.
 * Uses @balancer-lp/blockchain for encoding and @balancer-lp/shared for tick math.
 */

import { decodeEventLog, getAddress } from 'viem';
import {
  encodeApprove,
  encodeMint,
  encodeDecreaseLiquidity,
  encodeCollect,
  encodeExactInputSingle,
} from '@balancer-lp/blockchain';
import { rangeTicksFromPrice, getTicksFromTickCount } from '@balancer-lp/shared';

const MaxUint128 = BigInt(2) ** BigInt(128) - BigInt(1);

/** Uniswap V3: min sqrt price (tick -887272). Used for sqrtPriceLimitX96 when swapping token0→token1. */
const MIN_SQRT_RATIO = BigInt(4295128739);
/** Uniswap V3: max sqrt price (tick 887272). Used for sqrtPriceLimitX96 when swapping token1→token0. */
const MAX_SQRT_RATIO = BigInt('1461446703485210103287273052203988822378723970342');
/** Returns valid sqrtPriceLimitX96 for exactInputSingle (zeroForOne = token0→token1). */
function getSqrtPriceLimitForSwap(zeroForOne: boolean): bigint {
  return zeroForOne ? MIN_SQRT_RATIO + BigInt(1) : MAX_SQRT_RATIO - BigInt(1);
}

export type StrategyType = 'simple' | 'swap_middle' | 'avoid_il';

/** Build lower/upper ticks for a new position from current price and range %. */
export function getTicksForMint(
  currentPrice: number,
  rangePercent: number,
  tickSpacing: number,
  strategyType: StrategyType
): { lowerTick: number; upperTick: number } {
  const symmetric = strategyType === 'simple' || strategyType === 'swap_middle';
  return rangeTicksFromPrice(currentPrice, rangePercent, tickSpacing, symmetric);
}

/** Build lower/upper ticks from current tick and half-width in tick steps (±N). */
export function getTicksForMintFromTicks(
  currentTick: number,
  tickRangeHalf: number,
  tickSpacing: number
): { lowerTick: number; upperTick: number } {
  return getTicksFromTickCount(currentTick, tickRangeHalf, tickSpacing);
}

/** ERC20 approve calldata for NPM (before mint). */
export function buildApproveCalldata(spender: string, amount: bigint): string {
  return encodeApprove(spender, amount);
}

/** NPM.mint calldata for opening a position. */
export function buildMintCalldata(params: {
  token0: string;
  token1: string;
  fee: number;
  tickLower: number;
  tickUpper: number;
  amount0Desired: bigint;
  amount1Desired: bigint;
  recipient: string;
  deadline: number;
}): string {
  return encodeMint({
    token0: params.token0,
    token1: params.token1,
    fee: params.fee,
    tickLower: params.tickLower,
    tickUpper: params.tickUpper,
    amount0Desired: params.amount0Desired,
    amount1Desired: params.amount1Desired,
    amount0Min: BigInt(0),
    amount1Min: BigInt(0),
    recipient: params.recipient,
    deadline: params.deadline,
  });
}

/** NPM.decreaseLiquidity calldata (full liquidity). */
export function buildDecreaseLiquidityCalldata(
  tokenId: bigint,
  liquidity: bigint,
  deadline: number
): string {
  return encodeDecreaseLiquidity(tokenId, liquidity, BigInt(0), BigInt(0), deadline);
}

/** NPM.collect calldata. */
export function buildCollectCalldata(tokenId: bigint, recipient: string): string {
  return encodeCollect(tokenId, recipient, MaxUint128, MaxUint128);
}

/** Slippage in bps (e.g. 1000 = 10%). Used to compute amountOutMinimum so simulation and tx succeed. */
const DEFAULT_SLIPPAGE_BPS = 1000;

/**
 * Estimate minimum amount out for exactInputSingle from spot price, with slippage.
 * zeroForOne = token0→token1: amountOut_token1 ≈ amountIn * price * 10^dec1 / 10^dec0.
 * oneForZero: amountOut_token0 ≈ amountIn / price * 10^dec0 / 10^dec1.
 * Returns at least 1 wei so the router/simulation does not treat as "accept 0".
 */
export function getAmountOutMinimumEstimate(
  amountIn: bigint,
  priceToken1PerToken0: number,
  zeroForOne: boolean,
  decimals0: number,
  decimals1: number,
  slippageBps: number = DEFAULT_SLIPPAGE_BPS
): bigint {
  if (amountIn === BigInt(0) || !Number.isFinite(priceToken1PerToken0) || priceToken1PerToken0 <= 0) {
    return BigInt(1);
  }
  const dec0 = TEN ** BigInt(decimals0);
  const dec1 = TEN ** BigInt(decimals1);
  const priceScaled = BigInt(Math.round(priceToken1PerToken0 * Number(SCALE18)));
  let amountOutWei: bigint;
  if (zeroForOne) {
    amountOutWei = (amountIn * priceScaled * dec1) / (SCALE18 * dec0);
  } else {
    if (priceScaled === BigInt(0)) return BigInt(1);
    amountOutWei = (amountIn * SCALE18 * dec0) / (priceScaled * dec1);
  }
  const amountOutMin = (amountOutWei * BigInt(10000 - slippageBps)) / BigInt(10000);
  return amountOutMin > BigInt(0) ? amountOutMin : BigInt(1);
}

/** SwapRouter.exactInputSingle calldata for rebalance (swap to proportion). zeroForOne = token0 → token1. */
export function buildSwapCalldata(params: {
  tokenIn: string;
  tokenOut: string;
  fee: number;
  /** Router address is used for ABI compatibility (SwapRouter vs SwapRouter02). */
  routerAddress?: string;
  recipient: string;
  deadline: number;
  amountIn: bigint;
  amountOutMinimum?: bigint;
  /** true = token0→token1, false = token1→token0. Required for valid sqrtPriceLimitX96. */
  zeroForOne: boolean;
}): string {
  const amountOutMin = params.amountOutMinimum ?? BigInt(1);
  return encodeExactInputSingle({
    tokenIn: getAddress(params.tokenIn),
    tokenOut: getAddress(params.tokenOut),
    fee: params.fee,
    recipient: getAddress(params.recipient),
    deadline: params.deadline,
    amountIn: params.amountIn,
    amountOutMinimum: amountOutMin < BigInt(1) ? BigInt(1) : amountOutMin,
    sqrtPriceLimitX96: getSqrtPriceLimitForSwap(params.zeroForOne),
  }, { routerAddress: params.routerAddress });
}

/** Compute swap amount to move toward 50/50 by value (price = token1 per token0, human). */
export function getSwapAmountForBalance(
  amount0: bigint,
  amount1: bigint,
  priceToken1PerToken0: number,
  swapShareBps: number = 5000
): { swapToken0ForToken1: boolean; amountIn: bigint } {
  const value0InToken1Human = Number(amount0) / 1e18 * priceToken1PerToken0;
  const value1Human = Number(amount1) / 1e6;
  const swapToken0ForToken1 = value0InToken1Human > value1Human;
  const amountIn = swapToken0ForToken1
    ? (amount0 * BigInt(swapShareBps)) / BigInt(10000)
    : (amount1 * BigInt(swapShareBps)) / BigInt(10000);
  return { swapToken0ForToken1, amountIn };
}

const TEN = BigInt(10);
const RATIO_SCALE = BigInt(1e12);
const SCALE18 = BigInt(1e18);

/**
 * One-sided deposit: we have only token0 or only token1. Compute how much to swap so that
 * after swap the amounts match the range ratio (token1/token0 = ratio, price = token1 per token0).
 * - Only token1 (amount0=0): swap token1→token0 so (amount1 - amountIn) / amountOut = ratio, amountOut ≈ amountIn/price → amountIn = amount1 * price / (ratio + price).
 * - Only token0 (amount1=0): swap token0→token1 so amountOut / (amount0 - amountIn) = ratio, amountOut ≈ amountIn * price → amountIn = amount0 * ratio / (ratio + price).
 */
export function getSwapAmountForOneSided(
  amount0: bigint,
  amount1: bigint,
  ratioToken1PerToken0: number,
  priceToken1PerToken0: number,
  decimals0: number,
  decimals1: number
): { swapToken0ForToken1: boolean; amountIn: bigint } {
  if (!Number.isFinite(priceToken1PerToken0) || priceToken1PerToken0 <= 0) {
    return { swapToken0ForToken1: false, amountIn: BigInt(0) };
  }
  if (amount0 === BigInt(0) && amount1 > BigInt(0)) {
    if (ratioToken1PerToken0 === Infinity || !Number.isFinite(ratioToken1PerToken0) || ratioToken1PerToken0 < 0) {
      return { swapToken0ForToken1: false, amountIn: BigInt(0) };
    }
    if (ratioToken1PerToken0 === 0) {
      return { swapToken0ForToken1: false, amountIn: amount1 };
    }
    const sum = ratioToken1PerToken0 + priceToken1PerToken0;
    if (sum <= 0) return { swapToken0ForToken1: false, amountIn: BigInt(0) };
    const amountInNum = (Number(amount1) * priceToken1PerToken0) / sum;
    const amountIn = BigInt(Math.round(amountInNum));
    return { swapToken0ForToken1: false, amountIn: amountIn > amount1 ? amount1 : amountIn };
  }
  if (amount1 === BigInt(0) && amount0 > BigInt(0)) {
    if (ratioToken1PerToken0 === 0 || !Number.isFinite(ratioToken1PerToken0) || ratioToken1PerToken0 < 0) {
      return { swapToken0ForToken1: true, amountIn: amount0 };
    }
    if (ratioToken1PerToken0 === Infinity) {
      return { swapToken0ForToken1: true, amountIn: BigInt(0) };
    }
    const sum = ratioToken1PerToken0 + priceToken1PerToken0;
    if (sum <= 0) return { swapToken0ForToken1: true, amountIn: BigInt(0) };
    const amountInNum = (Number(amount0) * ratioToken1PerToken0) / sum;
    const amountIn = BigInt(Math.round(amountInNum));
    return { swapToken0ForToken1: true, amountIn: amountIn > amount0 ? amount0 : amountIn };
  }
  return { swapToken0ForToken1: false, amountIn: BigInt(0) };
}

/**
 * Compute swap direction and amount to reach target ratio (token1 per token0, human).
 * Target: amount1_human / amount0_human = ratioToken1PerToken0 after the swap.
 * Uses current price so that we swap the right amount: which side is in excess by value,
 * and how much of that side to swap so that after swap the proportions match.
 * For one-sided deposit (only token0 or only token1), uses getSwapAmountForOneSided.
 * priceToken1PerToken0 is required for two-sided case to compute correct amountIn.
 */
export function getSwapAmountForProportion(
  amount0: bigint,
  amount1: bigint,
  ratioToken1PerToken0: number,
  decimals0: number,
  decimals1: number,
  priceToken1PerToken0?: number
): { swapToken0ForToken1: boolean; amountIn: bigint } {
  const oneSided =
    Number.isFinite(priceToken1PerToken0) &&
    priceToken1PerToken0! > 0 &&
    ((amount0 === BigInt(0) && amount1 > BigInt(0)) || (amount1 === BigInt(0) && amount0 > BigInt(0)));
  if (oneSided) {
    return getSwapAmountForOneSided(amount0, amount1, ratioToken1PerToken0, priceToken1PerToken0!, decimals0, decimals1);
  }
  if (ratioToken1PerToken0 <= 0 || !Number.isFinite(ratioToken1PerToken0)) {
    return { swapToken0ForToken1: false, amountIn: BigInt(0) };
  }
  if (ratioToken1PerToken0 === Infinity) {
    return { swapToken0ForToken1: true, amountIn: amount0 };
  }
  const dec0 = TEN ** BigInt(decimals0);
  const dec1 = TEN ** BigInt(decimals1);
  const R = ratioToken1PerToken0;
  const price = priceToken1PerToken0 ?? 0;

  if (amount0 <= BigInt(0) || amount1 <= BigInt(0)) {
    return { swapToken0ForToken1: false, amountIn: BigInt(0) };
  }

  const R_scaled = BigInt(Math.round(R * Number(SCALE18)));
  const amount1DesiredWei = (amount0 * R_scaled * dec1) / (SCALE18 * dec0);

  if (price <= 0 || !Number.isFinite(price)) {
    if (amount1 >= amount1DesiredWei) {
      return { swapToken0ForToken1: false, amountIn: amount1 - amount1DesiredWei };
    }
    const amount0DesiredWei = (amount1 * SCALE18 * dec0) / (R_scaled * dec1);
    const excess = amount0 > amount0DesiredWei ? amount0 - amount0DesiredWei : BigInt(0);
    return { swapToken0ForToken1: true, amountIn: excess };
  }

  const price_scaled = BigInt(Math.round(price * Number(SCALE18)));
  const sumPR = price_scaled + R_scaled;
  if (sumPR <= BigInt(0)) return { swapToken0ForToken1: false, amountIn: BigInt(0) };

  const TOLERANCE_BPS = 50;
  const amount1Min = (amount1DesiredWei * BigInt(10000 - TOLERANCE_BPS)) / BigInt(10000);
  const amount1Max = (amount1DesiredWei * BigInt(10000 + TOLERANCE_BPS)) / BigInt(10000);
  if (amount1 >= amount1Min && amount1 <= amount1Max) {
    return { swapToken0ForToken1: false, amountIn: BigInt(0) };
  }

  if (amount1 > amount1DesiredWei) {
    const num = amount1 * dec0 - (amount0 * R_scaled * dec1) / SCALE18;
    if (num <= BigInt(0)) return { swapToken0ForToken1: false, amountIn: BigInt(0) };
    const amountIn = (num * price_scaled) / (dec0 * sumPR);
    if (amountIn >= amount1) return { swapToken0ForToken1: false, amountIn: amount1 - BigInt(1) };
    return { swapToken0ForToken1: false, amountIn };
  } else {
    const num = (amount0 * R_scaled * dec1) / SCALE18 - amount1 * dec0;
    if (num <= BigInt(0)) return { swapToken0ForToken1: true, amountIn: BigInt(0) };
    const amountIn = (num * SCALE18) / (dec1 * sumPR);
    if (amountIn >= amount0) return { swapToken0ForToken1: true, amountIn: amount0 - BigInt(1) };
    return { swapToken0ForToken1: true, amountIn };
  }
}

/** ERC721 Transfer topic (Transfer(address,address,uint256)). */
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef' as const;

/** Parse mint tx receipt for new NFT tokenId (Transfer from zero = mint). */
export function parseMintTokenIdFromReceipt(
  logs: { address: string; topics: readonly string[] }[],
  npmAddress: string
): string | null {
  const npmLower = npmAddress.toLowerCase();
  for (const log of logs) {
    if (log.address.toLowerCase() !== npmLower) continue;
    if (log.topics[0] === TRANSFER_TOPIC && log.topics.length >= 4) {
      return String(BigInt(log.topics[3]));
    }
  }
  return null;
}

/** Collect event: (uint256 indexed tokenId, address recipient, uint256 amount0, uint256 amount1) */
const COLLECT_ABI = {
  type: 'event',
  name: 'Collect',
  inputs: [
    { name: 'tokenId', type: 'uint256', indexed: true },
    { name: 'recipient', type: 'address', indexed: true },
    { name: 'amount0', type: 'uint256', indexed: false },
    { name: 'amount1', type: 'uint256', indexed: false },
  ],
} as const;

/** Parse Collect event from NPM collect tx receipt. */
export function parseCollectAmountsFromReceipt(
  logs: { address: string; topics: readonly string[]; data: string }[],
  npmAddress: string,
  tokenId: string
): { amount0: bigint; amount1: bigint } | null {
  const tokenIdHex = BigInt(tokenId);
  const npmLower = npmAddress.toLowerCase();
  for (const log of logs) {
    if (log.address.toLowerCase() !== npmLower || !log.data) continue;
    try {
      const decoded = decodeEventLog({ abi: [COLLECT_ABI], data: log.data as `0x${string}`, topics: log.topics as [`0x${string}`, ...`0x${string}`[]] });
      if (decoded.args && 'tokenId' in decoded.args && BigInt((decoded.args as { tokenId: bigint }).tokenId) === tokenIdHex) {
        const a = decoded.args as { amount0: bigint; amount1: bigint };
        return { amount0: a.amount0, amount1: a.amount1 };
      }
    } catch {
      // skip
    }
  }
  return null;
}
