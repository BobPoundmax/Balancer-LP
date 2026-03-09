import type { FeeBps, StrategyType } from './constants.js';

export interface NetworkConfig {
  chainId: number;
  name: string;
  rpcUrl: string;
  factoryAddress: string;
  nonfungiblePositionManagerAddress: string;
  swapRouterAddress?: string;
}

export interface PoolConfig {
  poolAddress: string;
  chainId: number;
  token0Symbol: string;
  token1Symbol: string;
  token0Address: string;
  token1Address: string;
  feeBps: FeeBps;
  tickSpacing: number;
}

export interface CreateStrategyInput {
  walletAddress: string;
  poolId: string;
  rangePercent: number;
  strategyType: StrategyType;
  avgAssetPrice?: number;
  assetAmount?: string;
  stableAmount?: string;
}

export interface RangeBounds {
  lowerTick: number;
  upperTick: number;
  lowerPrice: number;
  upperPrice: number;
}
