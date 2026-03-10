/**
 * Uniswap v3 fee tiers and tick spacing (per pool fee).
 * https://docs.uniswap.org/contracts/v3/reference/core/UniswapV3Factory#feeamounttickspacing
 */
export const FEE_TICK_SPACING: Record<number, number> = {
  500: 10,
  3000: 60,
  10000: 200,
} as const;

export const FEE_BPS_LIST = [500, 3000, 10000] as const;
export type FeeBps = (typeof FEE_BPS_LIST)[number];

export const STRATEGY_TYPES = ['simple', 'swap_middle', 'avoid_il'] as const;
export type StrategyType = (typeof STRATEGY_TYPES)[number];

export const REBALANCE_JOB_STATUSES = ['pending', 'processing', 'completed', 'failed'] as const;
export type RebalanceJobStatus = (typeof REBALANCE_JOB_STATUSES)[number];

/** Uniswap v3 price = 1.0001^tick */
export const Q = 1.0001;
