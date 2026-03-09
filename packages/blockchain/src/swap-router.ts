/**
 * Stub for Uniswap V3 SwapRouter (exactInput / exactOutput).
 * Used when rebalancing: after collect(), swap one token for the other to match
 * desired ratio before minting the new position.
 * Full implementation will use SwapRouter ABI in the Execution Worker.
 */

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

/**
 * Stub: build exactInputSingle calldata for a single-hop swap.
 * Real implementation will encode SwapRouter.exactInputSingle(ExactInputSingleParams).
 */
export function encodeExactInputSingle(_params: ExactInputSingleParams): string {
  return '0x';
}

/**
 * Stub: build exactInput calldata for multi-hop swap (if needed later).
 */
export function encodeExactInput(
  _path: string,
  _recipient: string,
  _deadline: number,
  _amountIn: bigint,
  _amountOutMinimum: bigint
): string {
  return '0x';
}
