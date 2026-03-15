import { Q } from './constants.js';

/**
 * Uniswap v3: price = 1.0001^tick  =>  tick = log(price) / log(1.0001)
 * Returns tick for a given price (token1 per token0 in human form).
 */
export function priceToTick(price: number): number {
  if (price <= 0) return -887272; // min tick
  return Math.floor(Math.log(price) / Math.log(Q));
}

/**
 * Uniswap v3: price = 1.0001^tick
 * Returns human-readable price (token1 per token0) for a given tick.
 */
export function tickToPrice(tick: number): number {
  return Math.pow(Q, tick);
}

/**
 * Align tick to valid tick spacing (floor for lower bound).
 */
export function alignTickLower(tick: number, tickSpacing: number): number {
  return Math.floor(tick / tickSpacing) * tickSpacing;
}

/**
 * Align tick to valid tick spacing (ceil for upper bound).
 */
export function alignTickUpper(tick: number, tickSpacing: number): number {
  return Math.ceil(tick / tickSpacing) * tickSpacing;
}

/**
 * sqrt(price) at a given tick (price = Q^tick = token1 per token0, human).
 * Used for liquidity amount ratio in range.
 */
function sqrtPriceAtTick(tick: number): number {
  return Math.pow(Q, tick / 2);
}

/**
 * Get the ratio amount1/amount0 (token1 per token0) in human units for adding liquidity
 * in the range [tickLower, tickUpper] at the given current price.
 * Uses Uniswap V3 style: amount0 ∝ (1/sqrt(P) - 1/sqrt(Pb)), amount1 ∝ (sqrt(P) - sqrt(Pa)).
 * Returns ratioToken1PerToken0 so that amount1_human = amount0_human * ratioToken1PerToken0.
 */
export function getAmountsRatioForRange(
  price: number,
  tickLower: number,
  tickUpper: number,
  decimals0: number,
  decimals1: number
): number {
  if (price <= 0) return 0;
  const sqrtP = Math.sqrt(price);
  const sqrtPa = sqrtPriceAtTick(tickLower);
  const sqrtPb = sqrtPriceAtTick(tickUpper);
  // Price must be inside range for both amounts to be non-zero
  const priceLower = tickToPrice(tickLower);
  const priceUpper = tickToPrice(tickUpper);
  if (price <= priceLower) return 0; // only token0 needed
  if (price >= priceUpper) return Infinity; // only token1 needed
  const invDiff = 1 / sqrtP - 1 / sqrtPb;
  if (invDiff <= 0) return 0;
  const amount1PerAmount0Raw = (sqrtP - sqrtPa) / invDiff;
  // Convert to human ratio: amount1/amount0 in human = (amount1_raw/10^d1)/(amount0_raw/10^d0) = amount1PerAmount0Raw * 10^(decimals0 - decimals1)
  return amount1PerAmount0Raw * Math.pow(10, decimals0 - decimals1);
}

/**
 * Compute lower and upper ticks from current tick and half-width in tick steps (e.g. ±3 steps).
 * lowerTick = alignTickLower(currentTick - tickCountHalf * tickSpacing, tickSpacing)
 * upperTick = alignTickUpper(currentTick + tickCountHalf * tickSpacing, tickSpacing)
 */
export function getTicksFromTickCount(
  currentTick: number,
  tickCountHalf: number,
  tickSpacing: number
): { lowerTick: number; upperTick: number } {
  const lowerTick = alignTickLower(
    currentTick - tickCountHalf * tickSpacing,
    tickSpacing
  );
  const upperTick = alignTickUpper(
    currentTick + tickCountHalf * tickSpacing,
    tickSpacing
  );
  return { lowerTick, upperTick };
}

/**
 * Compute lower and upper ticks from a price and range percent, aligned to spacing.
 * For symmetric range around P: lower = P / sqrt(1+λ), upper = P * sqrt(1+λ).
 * tick = log(price)/log(1.0001); then align.
 */
export function rangeTicksFromPrice(
  currentPrice: number,
  rangePercent: number,
  tickSpacing: number,
  symmetric: boolean
): { lowerTick: number; upperTick: number } {
  const lambda = rangePercent / 100;
  let lowerPrice: number;
  let upperPrice: number;
  if (symmetric) {
    const sqrtOnePlusLambda = Math.sqrt(1 + lambda);
    lowerPrice = currentPrice / sqrtOnePlusLambda;
    upperPrice = currentPrice * sqrtOnePlusLambda;
  } else {
    // one-sided: upper = P, lower = P*(1-λ)
    upperPrice = currentPrice;
    lowerPrice = currentPrice * (1 - lambda);
  }
  const lowerTick = alignTickLower(priceToTick(lowerPrice), tickSpacing);
  const upperTick = alignTickUpper(priceToTick(upperPrice), tickSpacing);
  return { lowerTick, upperTick };
}
