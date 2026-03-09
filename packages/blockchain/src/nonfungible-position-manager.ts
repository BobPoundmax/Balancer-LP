import { Contract, Interface, Provider } from 'ethers';
import { NONFUNGIBLE_POSITION_MANAGER_ABI } from './abis/nonfungible-position-manager.js';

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

const NPM_INTERFACE = new Interface(NONFUNGIBLE_POSITION_MANAGER_ABI as unknown as string[]);

/**
 * Fetches position details by token id from NonfungiblePositionManager.positions(tokenId).
 */
export async function getPosition(
  provider: Provider,
  npmAddress: string,
  tokenId: bigint
): Promise<PositionInfo | null> {
  try {
    const npm = new Contract(npmAddress, NONFUNGIBLE_POSITION_MANAGER_ABI, provider);
    const result = await npm.positions(tokenId);
    return {
      nonce: result[0],
      operator: result[1],
      token0: result[2],
      token1: result[3],
      fee: Number(result[4]),
      tickLower: Number(result[5]),
      tickUpper: Number(result[6]),
      liquidity: result[7],
      feeGrowthInside0LastX128: result[8],
      feeGrowthInside1LastX128: result[9],
      tokensOwed0: result[10],
      tokensOwed1: result[11],
    };
  } catch {
    return null;
  }
}

/**
 * Builds decreaseLiquidity calldata for NonfungiblePositionManager.decreaseLiquidity(DecreaseLiquidityParams).
 */
export function encodeDecreaseLiquidity(
  tokenId: bigint,
  liquidity: bigint,
  amount0Min: bigint,
  amount1Min: bigint,
  deadline: number
): string {
  const params = {
    tokenId,
    liquidity,
    amount0Min,
    amount1Min,
    deadline,
  };
  return NPM_INTERFACE.encodeFunctionData('decreaseLiquidity', [params]);
}

/**
 * Builds collect calldata for NonfungiblePositionManager.collect(CollectParams).
 */
export function encodeCollect(
  tokenId: bigint,
  recipient: string,
  amount0Max: bigint,
  amount1Max: bigint
): string {
  const params = {
    tokenId,
    recipient,
    amount0Max,
    amount1Max,
  };
  return NPM_INTERFACE.encodeFunctionData('collect', [params]);
}

/**
 * Builds mint calldata for NonfungiblePositionManager.mint(MintParams).
 */
export function encodeMint(params: {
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
  const mintParams = {
    token0: params.token0,
    token1: params.token1,
    fee: params.fee,
    tickLower: params.tickLower,
    tickUpper: params.tickUpper,
    amount0Desired: params.amount0Desired,
    amount1Desired: params.amount1Desired,
    amount0Min: params.amount0Min,
    amount1Min: params.amount1Min,
    recipient: params.recipient,
    deadline: params.deadline,
  };
  return NPM_INTERFACE.encodeFunctionData('mint', [mintParams]);
}
