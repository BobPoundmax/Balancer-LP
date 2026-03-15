import { describe, it, expect } from 'vitest';
import {
  priceToTick,
  tickToPrice,
  alignTickLower,
  alignTickUpper,
  getTicksFromTickCount,
  getAmountsRatioForRange,
  rangeTicksFromPrice,
} from './tickMath.js';
import { Q } from './constants.js';

describe('tickMath', () => {
  it('round-trips tick -> price -> tick', () => {
    const ticks = [0, 1, -1, 100, -100, 887272, -887272];
    for (const tick of ticks) {
      const price = tickToPrice(tick);
      const back = priceToTick(price);
      expect(Math.abs(back - tick)).toBeLessThanOrEqual(1);
      expect(price).toBeCloseTo(Math.pow(Q, tick), 12);
    }
  });

  it('priceToTick clamps non-positive prices to min tick', () => {
    expect(priceToTick(0)).toBe(-887272);
    expect(priceToTick(-1)).toBe(-887272);
  });

  it('getTicksFromTickCount returns symmetric range around current tick', () => {
    const currentTick = 200100; // divisible by 60 so no alignment offset
    const tickCountHalf = 3;
    const tickSpacing = 60;

    const { lowerTick, upperTick } = getTicksFromTickCount(
      currentTick,
      tickCountHalf,
      tickSpacing
    );

    expect(lowerTick % tickSpacing).toBe(0);
    expect(upperTick % tickSpacing).toBe(0);
    expect(lowerTick).toBeLessThan(currentTick);
    expect(upperTick).toBeGreaterThan(currentTick);
    expect(lowerTick).toBe(currentTick - tickCountHalf * tickSpacing);
    expect(upperTick).toBe(currentTick + tickCountHalf * tickSpacing);
  });

  it('getTicksFromTickCount aligns when offset would break spacing', () => {
    const currentTick = 123;
    const tickCountHalf = 2;
    const tickSpacing = 60;

    const { lowerTick, upperTick } = getTicksFromTickCount(
      currentTick,
      tickCountHalf,
      tickSpacing
    );

    expect(lowerTick % tickSpacing).toBe(0);
    expect(upperTick % tickSpacing).toBe(0);
    expect(lowerTick).toBeLessThanOrEqual(currentTick - tickCountHalf * tickSpacing);
    expect(upperTick).toBeGreaterThanOrEqual(currentTick + tickCountHalf * tickSpacing);
  });

  it('alignTickLower floors to spacing', () => {
    expect(alignTickLower(123, 10)).toBe(120);
    expect(alignTickLower(-123, 10)).toBe(-130);
  });

  it('alignTickUpper ceils to spacing', () => {
    expect(alignTickUpper(123, 10)).toBe(130);
    expect(alignTickUpper(-123, 10)).toBe(-120);
  });

  it('rangeTicksFromPrice builds symmetric range around price', () => {
    const currentPrice = 2000;
    const rangePercent = 10; // λ = 0.10
    const tickSpacing = 60;

    const { lowerTick, upperTick } = rangeTicksFromPrice(
      currentPrice,
      rangePercent,
      tickSpacing,
      true
    );

    const lowerPrice = tickToPrice(lowerTick);
    const upperPrice = tickToPrice(upperTick);

    const approxFactor = Math.sqrt(1 + rangePercent / 100);
    expect(lowerPrice).toBeLessThan(currentPrice);
    expect(upperPrice).toBeGreaterThan(currentPrice);
    const ratio = upperPrice / lowerPrice;
    const idealFactor = approxFactor * approxFactor; // = 1 + rangePercent/100
    const tolerance = 0.01;
    expect(ratio).toBeGreaterThanOrEqual(idealFactor - tolerance);
    expect(ratio).toBeLessThanOrEqual(idealFactor + tolerance);
    expect(lowerTick % tickSpacing).toBe(0);
    expect(upperTick % tickSpacing).toBe(0);
  });

  it('rangeTicksFromPrice builds one-sided range when symmetric = false', () => {
    const currentPrice = 2000;
    const rangePercent = 20; // λ = 0.20
    const tickSpacing = 10;

    const { lowerTick, upperTick } = rangeTicksFromPrice(
      currentPrice,
      rangePercent,
      tickSpacing,
      false
    );

    const lowerPrice = tickToPrice(lowerTick);
    const upperPrice = tickToPrice(upperTick);

    expect(upperPrice).toBeGreaterThanOrEqual(currentPrice * 0.99);
    expect(upperPrice).toBeLessThanOrEqual(currentPrice * 1.01);
    expect(lowerPrice).toBeLessThan(currentPrice);
    expect(lowerPrice / currentPrice).toBeCloseTo(1 - rangePercent / 100, 2);
  });

  it('getAmountsRatioForRange returns positive ratio when price inside range', () => {
    const price = 2000; // token1 per token0 (e.g. USDC per ETH)
    const tickAtPrice = priceToTick(price); // ~76022
    const tickLower = tickAtPrice - 60;
    const tickUpper = tickAtPrice + 60;
    const decimals0 = 18;
    const decimals1 = 6;

    const ratio = getAmountsRatioForRange(price, tickLower, tickUpper, decimals0, decimals1);

    expect(ratio).toBeGreaterThan(0);
    expect(ratio).toBeLessThan(Infinity);
    expect(Number.isFinite(ratio)).toBe(true);
  });

  it('getAmountsRatioForRange returns 0 when price below range', () => {
    const tickLower = 76000;
    const tickUpper = 76200;
    const priceLower = tickToPrice(tickLower);
    const price = priceLower * 0.5;
    const ratio = getAmountsRatioForRange(price, tickLower, tickUpper, 18, 6);
    expect(ratio).toBe(0);
  });

  it('getAmountsRatioForRange returns Infinity when price above range', () => {
    const tickLower = 76000;
    const tickUpper = 76200;
    const priceUpper = tickToPrice(tickUpper);
    const price = priceUpper * 2;
    const ratio = getAmountsRatioForRange(price, tickLower, tickUpper, 18, 6);
    expect(ratio).toBe(Infinity);
  });
});

