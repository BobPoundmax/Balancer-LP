import { Interface } from 'ethers';
import { SWAP_ROUTER_ABI } from './abis/swap-router.js';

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

/**
 * Builds exactInputSingle calldata for SwapRouter.exactInputSingle(ExactInputSingleParams).
 */
export function encodeExactInputSingle(params: ExactInputSingleParams): string {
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
