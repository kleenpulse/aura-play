// The performance harness's statistics (scripts/perf/stats.ts).
import { describe, expect, test } from "bun:test";
import { ALPHA, bestP, binomial, compare, frameInterval, framePacing, median, quantile, summarize } from "./stats";

describe("summaries", () => {
  test("median and quantiles of odd and even counts", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(quantile([1, 2, 3, 4, 5], 0.95)).toBeCloseTo(4.8);
    expect(Number.isNaN(median([]))).toBe(true);
  });

  test("spread is the range over the median, and 0 when the median is 0", () => {
    expect(summarize([8, 10, 12])).toEqual({ n: 3, median: 10, min: 8, max: 12, spread: 0.4 });
    expect(summarize([0, 0, 1]).spread).toBe(0);
  });
});

describe("compare", () => {
  test("binomial and the exact p of complete separation", () => {
    expect(binomial(10, 5)).toBe(252);
    expect(bestP(5, 5)).toBeCloseTo(2 / 252);
    expect(bestP(4, 4)).toBeCloseTo(2 / 70);
    expect(bestP(3, 3)).toBeGreaterThan(ALPHA);
  });

  test("separated runs are a real change, in the right direction", () => {
    const worse = compare([10, 11, 12, 11, 10], [14, 15, 13, 16, 14]);
    expect(worse.verdict).toBe("worse");
    expect(worse.delta).toBe(3);
    expect(worse.p).toBeCloseTo(2 / 252);
    expect(compare([14, 15, 13, 16, 14], [10, 11, 12, 11, 10]).verdict).toBe("better");
    expect(compare([1, 2, 1, 2], [3, 4, 3, 4], false).verdict).toBe("better");
  });

  test("overlapping runs are noise, however far apart the medians are", () => {
    const c = compare([10, 10, 10, 10, 30], [20, 20, 20, 20, 9]);
    expect(c.verdict).toBe("same");
    expect(c.p).toBeNull();
  });

  test("too few runs can never show a change", () => {
    expect(compare([1, 1, 1], [9, 9, 9]).verdict).toBe("too-few-runs");
  });

  test("a zero base has no relative change", () => {
    expect(compare([0, 0, 0, 0], [1, 1, 1, 1]).deltaPct).toBeNull();
  });
});

describe("frame pacing", () => {
  test("the interval is the median idle gap", () => {
    expect(frameInterval([0, 16, 32, 49, 65, 100])).toBe(16);
  });

  test("a gap over 1.5 intervals is late and counts its missed frames", () => {
    const stamps = [0, 16.7, 33.3, 83.3, 100, 116.7];
    const pace = framePacing(stamps, 16.7);
    expect(pace.frames).toBe(6);
    expect(pace.late).toBe(1);
    expect(pace.dropped).toBe(2);
    expect(pace.worst).toBeCloseTo(50);
  });
});
