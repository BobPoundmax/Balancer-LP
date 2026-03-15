import { Interface } from 'ethers';
import { SWAP_ROUTER_ABI } from './abis/swap-router.js';

/** Uniswap V3 TickMath: minimum sqrt price (tick -887272). Pool requires sqrtPriceLimitX96 > this for zeroForOne. */
export const MIN_SQRT_RATIO = 4295128739n;
/** Uniswap V3 TickMath: maximum sqrt price (tick 887272). Pool requires sqrtPriceLimitX96 < this for oneForZero. */
export const MAX_SQRT_RATIO = 1461446703485210103287273052203988822378723970342n;

/**
 * Returns sqrtPriceLimitX96 for SwapRouter.exactInputSingle so the swap does not revert.
 * zeroForOne (token0 → token1): use MIN+1. oneForZero (token1 → token0): use MAX-1.
 */
export function getSqrtPriceLimitForSwap(zeroForOne: boolean): bigint {
  return zeroForOne ? MIN_SQRT_RATIO + 1n : MAX_SQRT_RATIO - 1n;
}

export interface ExactInputSingleParams {
  tokenIn: string;
  tokenOut: string;
  fee: number;
  recipient: string;
  deadline: number;
  amountIn: bigint;
  amountOutMinimum: bigint;
  sqrtPriceLimitX96: bigint;
}

const SWAP_ROUTER_INTERFACE = new Interface(SWAP_ROUTER_ABI as unknown as string[]);
const SWAP_ROUTER_02_V3_INTERFACE = new Interface([
  'function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) external payable returns (uint256 amountOut)',
] as string[]);
const SWAP_ROUTER_02_ADDRESSES = new Set([
  // Base mainnet Uniswap SwapRouter02
  '0x2626664c2603336e57b271c5c0b26f421741e481',
]);

function isSwapRouter02Address(address?: string): boolean {
  return !!address && SWAP_ROUTER_02_ADDRESSES.has(address.toLowerCase());
}

/**
 * Builds exactInputSingle calldata for SwapRouter.exactInputSingle(ExactInputSingleParams).
 */
export function encodeExactInputSingle(
  params: ExactInputSingleParams,
  options?: { routerAddress?: string }
): string {
  if (isSwapRouter02Address(options?.routerAddress)) {
    const swapParams = {
      tokenIn: params.tokenIn,
      tokenOut: params.tokenOut,
      fee: params.fee,
      recipient: params.recipient,
      amountIn: params.amountIn,
      amountOutMinimum: params.amountOutMinimum,
      sqrtPriceLimitX96: params.sqrtPriceLimitX96,
    };
    return SWAP_ROUTER_02_V3_INTERFACE.encodeFunctionData('exactInputSingle', [swapParams]);
  }
  const swapParams = {
    tokenIn: params.tokenIn,
    tokenOut: params.tokenOut,
    fee: params.fee,
    recipient: params.recipient,
    deadline: params.deadline,
    amountIn: params.amountIn,
    amountOutMinimum: params.amountOutMinimum,
    sqrtPriceLimitX96: params.sqrtPriceLimitX96,
  };
  return SWAP_ROUTER_INTERFACE.encodeFunctionData('exactInputSingle', [swapParams]);
}

/**
 * Builds exactInput calldata for multi-hop swap (SwapRouter.exactInput(ExactInputParams)).
 * path is encoded as bytes (e.g. tokenIn | fee | tokenOut for single hop, or full path for multi-hop).
 */
export function encodeExactInput(
  path: string,
  recipient: string,
  deadline: number,
  amountIn: bigint,
  amountOutMinimum: bigint
): string {
  const params = {
    path,
    recipient,
    deadline,
    amountIn,
    amountOutMinimum,
  };
  return SWAP_ROUTER_INTERFACE.encodeFunctionData('exactInput', [params]);
}
