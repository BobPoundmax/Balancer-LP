/**
 * ethers v6: Factory, Pool (slot0), sqrtPriceX96→price, NonfungiblePositionManager & SwapRouter stubs.
 */
export const PACKAGE_NAME = '@balancer-lp/blockchain';

// Factory
export { getPool } from './factory.js';
export { UNISWAP_V3_FACTORY_ABI } from './abis/factory.js';

// Pool & price
export { getSlot0, getPoolPrice } from './pool.js';
export type { Slot0Result } from './pool.js';
export { sqrtPriceX96ToPrice } from './price.js';

// NonfungiblePositionManager (stubs)
export {
  getPosition,
  encodeDecreaseLiquidity,
  encodeCollect,
  encodeMint,
} from './nonfungible-position-manager.js';
export type { PositionInfo } from './nonfungible-position-manager.js';

// SwapRouter (stubs)
export {
  encodeExactInputSingle,
  encodeExactInput,
} from './swap-router.js';
export type { ExactInputSingleParams } from './swap-router.js';
