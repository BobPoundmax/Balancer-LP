/**
 * Stub for Uniswap V3 NonfungiblePositionManager.
 * Used for: positions(), decreaseLiquidity(), collect(), mint().
 * Full implementation will use ethers Contract with NPM ABI when building
 * execution calldata in the Execution Worker.
 */

export interface PositionInfo {
  nonce: bigint;
  operator: string;
  token0: string;
  token1: string;
  fee: number;
  tickLower: number;
  tickUpper: number;
  liquidity: bigint;
  feeGrowthInside0LastX128: bigint;
  feeGrowthInside1LastX128: bigint;
  tokensOwed0: bigint;
  tokensOwed1: bigint;
}

/**
 * Stub: get position details by token id.
 * Real implementation will call NonfungiblePositionManager.positions(tokenId).
 */
export async function getPosition(
  _provider: unknown,
  _npmAddress: string,
  _tokenId: bigint
): Promise<PositionInfo | null> {
  // TODO: implement with NPM ABI when building execution worker
  return null;
}

/**
 * Stub: build decreaseLiquidity calldata.
 * Real implementation will encode call for NonfungiblePositionManager.decreaseLiquidity(DecreaseLiquidityParams).
 */
export function encodeDecreaseLiquidity(
  _tokenId: bigint,
  _liquidity: bigint,
  _amount0Min: bigint,
  _amount1Min: bigint,
  _deadline: number
): string {
  return '0x';
}

/**
 * Stub: build collect calldata.
 * Real implementation will encode NonfungiblePositionManager.collect(CollectParams).
 */
export function encodeCollect(
  _tokenId: bigint,
  _recipient: string,
  _amount0Max: bigint,
  _amount1Max: bigint
): string {
  return '0x';
}

/**
 * Stub: build mint calldata for new position.
 * Real implementation will encode NonfungiblePositionManager.mint(MintParams).
 */
export function encodeMint(_params: {
  token0: string;
  token1: string;
  fee: number;
  tickLower: number;
  tickUpper: number;
  amount0Desired: bigint;
  amount1Desired: bigint;
  amount0Min: bigint;
  amount1Min: bigint;
  recipient: string;
  deadline: number;
}): string {
  return '0x';
}
