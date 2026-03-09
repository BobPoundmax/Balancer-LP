import { describe, it, expect } from 'vitest';
import {
  priceToTick,
  tickToPrice,
  alignTickLower,
  alignTickUpper,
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
});

