/**
 * Minimal ABI for Uniswap V3 Factory (getPool only).
 */
export const UNISWAP_V3_FACTORY_ABI = [
  'function getPool(address tokenA, address tokenB, uint24 fee) external view returns (address pool)',
] as const;
