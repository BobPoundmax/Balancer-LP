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
