/**
 * Builds NPM (NonfungiblePositionManager) and SwapRouter calldata for rebalance flow:
 * decreaseLiquidity → collect → [optional swap] → mint.
 * Uses strategy + current price to compute new range ticks.
 */

import { Interface } from 'ethers';
import { getPosition, encodeDecreaseLiquidity, encodeCollect, encodeMint } from '@balancer-lp/blockchain';
import {
  alignTickLower,
  alignTickUpper,
  priceToTick,
  rangeTicksFromPrice,
  type StrategyType,
} from '@balancer-lp/shared';

const MaxUint128 = 2n ** 128n - 1n;

/** Uniswap V3 NPM Collect event for parsing receipt */
const NPM_COLLECT_EVENT = 'event Collect(uint256 indexed tokenId, address recipient, uint256 amount0, uint256 amount1)';
const NPM_COLLECT_IFACE = new Interface([NPM_COLLECT_EVENT]);

export interface RebalanceContext {
  chainId: number;
  npmAddress: string;
  poolToken0: string;
  poolToken1: string;
  fee: number;
  tickSpacing: number;
  rangePercent: number;
  strategyType: StrategyType;
  recipient: string;
}

export interface RebalanceCalldata {
  decreaseLiquidity: { to: string; data: string };
  collect: { to: string; data: string };
  mint: { to: string; data: string; amount0Desired: bigint; amount1Desired: bigint };
}

/**
 * Build calldata for the full rebalance sequence.
 * Caller must submit decreaseLiquidity first, wait for receipt, then submit collect,
 * parse Collect event for amount0/amount1, then call buildMintCalldata(amount0, amount1) or use mint from buildRebalanceCalldata with collected amounts.
 */
export function buildDecreaseLiquidityCalldata(
  tokenId: bigint,
  liquidity: bigint,
  deadline: number
): string {
  return encodeDecreaseLiquidity(tokenId, liquidity, 0n, 0n, deadline);
}

export function buildCollectCalldata(tokenId: bigint, recipient: string): string {
  return encodeCollect(tokenId, recipient, MaxUint128, MaxUint128);
}

/**
 * Build mint calldata for the new position with given ticks and amounts.
 */
export function buildMintCalldata(
  ctx: RebalanceContext,
  lowerTick: number,
  upperTick: number,
  amount0Desired: bigint,
  amount1Desired: bigint,
  deadline: number
): string {
  return encodeMint({
    token0: ctx.poolToken0,
    token1: ctx.poolToken1,
    fee: ctx.fee,
    tickLower: lowerTick,
    tickUpper: upperTick,
    amount0Desired,
    amount1Desired,
    amount0Min: 0n,
    amount1Min: 0n,
    recipient: ctx.recipient,
    deadline,
  });
}

/**
 * Compute new lower/upper ticks from current price and strategy params.
 */
export function computeNewTicks(
  currentPrice: number,
  rangePercent: number,
  tickSpacing: number,
  strategyType: StrategyType
): { lowerTick: number; upperTick: number } {
  // Base behaviour (used for first mint when we don't yet know which token we will end up in):
  // - simple, swap_middle: symmetric range around current price
  // - avoid_il: one-sided range [P*(1-λ), P]
  const symmetric = strategyType === 'simple' || strategyType === 'swap_middle';
  return rangeTicksFromPrice(currentPrice, rangePercent, tickSpacing, symmetric);
}

type HoldingSide = 'asset' | 'stable' | 'mixed';

function isStableSymbol(symbol: string | null | undefined): boolean {
  if (!symbol) return false;
  const s = symbol.toUpperCase();
  return s.includes('USDC') || s.includes('USDT') || s.includes('DAI');
}

export function classifyHoldingSide(
  amount0: bigint,
  amount1: bigint,
  token0Symbol?: string | null,
  token1Symbol?: string | null
): HoldingSide {
  const stable0 = isStableSymbol(token0Symbol ?? null);
  const stable1 = isStableSymbol(token1Symbol ?? null);

  if (amount0 === 0n && amount1 === 0n) return 'mixed';

  if (stable0 && !stable1) {
    if (amount0 > 0n && amount1 === 0n) return 'stable';
    if (amount0 === 0n && amount1 > 0n) return 'asset';
  }
  if (stable1 && !stable0) {
    if (amount1 > 0n && amount0 === 0n) return 'stable';
    if (amount1 === 0n && amount0 > 0n) return 'asset';
  }

  return 'mixed';
}

/**
 * Compute new ticks for rebalance, taking into account which side мы «оказались» после выхода из диапазона.
 *
 * - simple:
 *   - если в стейблах → [P*(1-λ), P] (вниз на Range %)
 *   - если в токене  → [P, P*(1+λ)] (вверх на Range %)
 * - swap_middle:
 *   - всегда центр по текущей цене (симметричный диапазон)
 * - avoid_il:
 *   - если в стейблах → [P*(1-λ), P] (как one-sided вниз)
 *   - если в токене  → [P, P*(1+2λ)] (расширенный диапазон вверх для снижения IL)
 * - mixed (оба токена) → запасной вариант: как базовый computeNewTicks.
 */
export function computeNewTicksForRebalance(
  currentPrice: number,
  rangePercent: number,
  tickSpacing: number,
  strategyType: StrategyType,
  side: HoldingSide
): { lowerTick: number; upperTick: number } {
  const lambda = rangePercent / 100;

  if (strategyType === 'swap_middle') {
    return rangeTicksFromPrice(currentPrice, rangePercent, tickSpacing, true);
  }

  if (side === 'mixed') {
    return computeNewTicks(currentPrice, rangePercent, tickSpacing, strategyType);
  }

  const tickAtPrice = priceToTick(currentPrice);

  if (strategyType === 'simple') {
    if (side === 'asset') {
      const lowerTick = alignTickLower(tickAtPrice, tickSpacing);
      const upperPrice = currentPrice * (1 + lambda);
      const upperTick = alignTickUpper(priceToTick(upperPrice), tickSpacing);
      return { lowerTick, upperTick };
    }
    // side === 'stable'
    return rangeTicksFromPrice(currentPrice, rangePercent, tickSpacing, false);
  }

  // strategyType === 'avoid_il'
  if (side === 'stable') {
    return rangeTicksFromPrice(currentPrice, rangePercent, tickSpacing, false);
  }

  // side === 'asset' for avoid_il: расширяем диапазон вверх сильнее, чем Range %
  const lowerTick = alignTickLower(tickAtPrice, tickSpacing);
  const upperPrice = currentPrice * (1 + lambda * 2);
  const upperTick = alignTickUpper(priceToTick(upperPrice), tickSpacing);
  return { lowerTick, upperTick };
}

/** Receipt-like shape for parsing (ethers TransactionReceipt has readonly logs). */
export type ReceiptLike = { logs: ReadonlyArray<{ address: string; topics: readonly string[]; data: string }> };

/**
 * Parse Collect event from NPM collect tx receipt to get amount0 and amount1.
 */
export function parseCollectAmountsFromReceipt(
  receipt: ReceiptLike,
  npmAddress: string,
  tokenId: bigint
): { amount0: bigint; amount1: bigint } | null {
  const topic0 = NPM_COLLECT_IFACE.getEvent('Collect')?.topicHash;
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== npmAddress.toLowerCase() || !log.topics[0] || log.topics[0] !== topic0) continue;
    try {
      const decoded = NPM_COLLECT_IFACE.decodeEventLog('Collect', log.data, log.topics);
      const logTokenId = BigInt(decoded.tokenId);
      if (logTokenId === tokenId) {
        return { amount0: BigInt(decoded.amount0.toString()), amount1: BigInt(decoded.amount1.toString()) };
      }
    } catch {
      // skip
    }
  }
  return null;
}

/**
 * Parse mint tx receipt for new NFT tokenId (ERC721 Transfer from zero address).
 */
export function parseMintTokenIdFromReceipt(
  receipt: ReceiptLike,
  npmAddress: string
): bigint | null {
  const TRANSFER_TOPIC = '0x' + 'ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== npmAddress.toLowerCase()) continue;
    if (log.topics[0] === TRANSFER_TOPIC && log.topics.length >= 4) {
      return BigInt(log.topics[3]);
    }
  }
  return null;
}

/** ERC20 balanceOf for fallback when Collect event is not available. Uses provider.call to avoid Contract/Provider type conflicts across packages. */
const ERC20_BALANCE_OF = new Interface(['function balanceOf(address account) view returns (uint256)']);

export async function getTokenBalances(
  provider: { call(tx: { to: string; data: string }): Promise<string> },
  token0: string,
  token1: string,
  account: string
): Promise<{ balance0: bigint; balance1: bigint }> {
  const data0 = ERC20_BALANCE_OF.encodeFunctionData('balanceOf', [account]);
  const data1 = ERC20_BALANCE_OF.encodeFunctionData('balanceOf', [account]);
  const [res0, res1] = await Promise.all([
    provider.call({ to: token0, data: data0 }),
    provider.call({ to: token1, data: data1 }),
  ]);
  const balance0 = BigInt(ERC20_BALANCE_OF.decodeFunctionResult('balanceOf', res0)[0]);
  const balance1 = BigInt(ERC20_BALANCE_OF.decodeFunctionResult('balanceOf', res1)[0]);
  return { balance0, balance1 };
}

export {
  getPosition,
};
