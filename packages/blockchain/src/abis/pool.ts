/**
 * Minimal ABI for Uniswap V3 Pool (slot0 only).
 * slot0 returns: sqrtPriceX96, tick, observationIndex, observationCardinality,
 * observationCardinalityNext, feeProtocol, unlocked.
 */
export const UNISWAP_V3_POOL_ABI = [
  'function slot0() external view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)',
] as const;
