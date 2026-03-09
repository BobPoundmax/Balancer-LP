import { BigNumberish } from 'ethers';

const Q96 = 2n ** 96n;

/**
 * Converts Uniswap V3 sqrtPriceX96 to human-readable price (token1 per token0).
 * sqrtPriceX96 is Q64.96: sqrt(price) * 2^96 where price = token1/token0 in raw units.
 *
 * @param sqrtPriceX96 - The sqrtPriceX96 value from Pool.slot0()
 * @param decimals0 - Token0 decimals (e.g. 18 for WETH)
 * @param decimals1 - Token1 decimals (e.g. 6 for USDC)
 * @returns Price as number: how much token1 per 1 token0 (human units)
 */
export function sqrtPriceX96ToPrice(
  sqrtPriceX96: BigNumberish,
  decimals0: number,
  decimals1: number
): number {
  const sqrtP = BigInt(sqrtPriceX96.toString());
  // ratio = sqrtPriceX96 / 2^96 (sqrt of price in raw units); then price = ratio^2
  const ratio = Number(sqrtP) / Number(Q96);
  const priceRaw = ratio * ratio;
  const decimalsFactor = 10 ** (decimals0 - decimals1);
  return priceRaw * decimalsFactor;
}
