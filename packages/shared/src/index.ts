/**
 * @balancer-lp/shared — types, chain/pool configs, constants, tick/price math.
 */

export const PACKAGE_NAME = '@balancer-lp/shared';

export {
  FEE_TICK_SPACING,
  FEE_BPS_LIST,
  STRATEGY_TYPES,
  REBALANCE_JOB_STATUSES,
  Q,
} from './constants.js';
export type { FeeBps, StrategyType, RebalanceJobStatus } from './constants.js';

export type {
  NetworkConfig,
  PoolConfig,
  CreateStrategyInput,
  RangeBounds,
} from './types.js';

export {
  priceToTick,
  tickToPrice,
  alignTickLower,
  alignTickUpper,
  getTicksFromTickCount,
  getAmountsRatioForRange,
  rangeTicksFromPrice,
} from './tickMath.js';
