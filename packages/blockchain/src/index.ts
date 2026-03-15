/**
 * ethers v6: Factory, Pool (slot0), sqrtPriceX96→price, NonfungiblePositionManager, SwapRouter.
 */
export const PACKAGE_NAME = '@balancer-lp/blockchain';

// Factory
export { getPool } from './factory.js';
export { UNISWAP_V3_FACTORY_ABI } from './abis/factory.js';

// Pool & price
export { getSlot0, getPoolPrice } from './pool.js';
export type { Slot0Result } from './pool.js';
export { sqrtPriceX96ToPrice } from './price.js';

// NonfungiblePositionManager
export {
  getOwnerPositionCount,
  getOwnerPositionTokenIds,
  getPosition,
  encodeDecreaseLiquidity,
  encodeCollect,
  encodeMint,
} from './nonfungible-position-manager.js';
export type { PositionInfo } from './nonfungible-position-manager.js';
export { NONFUNGIBLE_POSITION_MANAGER_ABI } from './abis/nonfungible-position-manager.js';

// SwapRouter
export {
  encodeExactInputSingle,
  encodeExactInput,
  MIN_SQRT_RATIO,
  MAX_SQRT_RATIO,
  getSqrtPriceLimitForSwap,
} from './swap-router.js';
export type { ExactInputSingleParams } from './swap-router.js';
export { SWAP_ROUTER_ABI } from './abis/swap-router.js';

// ERC20 (approve for NPM before mint)
export { encodeApprove } from './erc20.js';
