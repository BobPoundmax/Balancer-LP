import { Contract, Provider } from 'ethers';
import { UNISWAP_V3_POOL_ABI } from './abis/pool.js';
import { sqrtPriceX96ToPrice } from './price.js';

export interface Slot0Result {
  sqrtPriceX96: bigint;
  tick: number;
  observationIndex: number;
  observationCardinality: number;
  observationCardinalityNext: number;
  feeProtocol: number;
  unlocked: boolean;
}

/**
 * Fetches slot0 (current sqrt price, tick, etc.) for a Uniswap V3 pool.
 *
 * @param provider - ethers Provider
 * @param poolAddress - Uniswap V3 Pool contract address
 * @returns slot0 values (sqrtPriceX96, tick, ...)
 */
export async function getSlot0(
  provider: Provider,
  poolAddress: string
): Promise<Slot0Result> {
  const pool = new Contract(poolAddress, UNISWAP_V3_POOL_ABI, provider);
  const result = await pool.slot0();
  return {
    sqrtPriceX96: result[0],
    tick: Number(result[1]),
    observationIndex: result[2],
    observationCardinality: result[3],
    observationCardinalityNext: result[4],
    feeProtocol: result[5],
    unlocked: result[6],
  };
}

/**
 * Fetches the current pool price (token1 per token0) in human-readable form.
 *
 * @param provider - ethers Provider
 * @param poolAddress - Uniswap V3 Pool contract address
 * @param decimals0 - Token0 decimals (e.g. 18 for WETH)
 * @param decimals1 - Token1 decimals (e.g. 6 for USDC)
 * @returns Object with slot0 data and the derived price as number
 */
export async function getPoolPrice(
  provider: Provider,
  poolAddress: string,
  decimals0: number,
  decimals1: number
): Promise<{ slot0: Slot0Result; price: number }> {
  const slot0 = await getSlot0(provider, poolAddress);
  const price = sqrtPriceX96ToPrice(slot0.sqrtPriceX96, decimals0, decimals1);
  return { slot0, price };
}
