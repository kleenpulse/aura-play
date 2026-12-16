// Statistics for the performance harness: summarise repeated runs of one
// scenario, and decide whether two builds really differ.
//
// A difference is reported only when it beats the noise: every run of one
// build lies strictly on one side of every run of the other. Under "no
// change", each of the C(n+m, n) orderings of the pooled runs is equally
// likely, and only 2 of them separate completely, so p = 2 / C(n+m, n)
// (an exact two-sided permutation test). With 5 runs a side that is 0.008;
// with 4 it is 0.029; below 4 it can never reach 0.05, so we say so.

export type Summary = {
  n: number;
  median: number;
  min: number;
  max: number;
  /** Spread of the runs, (max - min) / |median|; 0 when the median is 0. */
  spread: number;
};

export type Verdict = "better" | "worse" | "same" | "too-few-runs";

export type Comparison = {
  base: Summary;
  head: Summary;
  delta: number;
  /** delta relative to the base median; null when the base median is 0. */
  deltaPct: number | null;
  /** Exact p for complete separation; null when the runs overlap. */
  p: number | null;
  verdict: Verdict;
};

export const ALPHA = 0.05;

export function median(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * Math.min(1, Math.max(0, q));
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export function summarize(values: readonly number[]): Summary {
  const med = median(values);
  const min = values.length ? Math.min(...values) : Number.NaN;
  const max = values.length ? Math.max(...values) : Number.NaN;
  return { n: values.length, median: med, min, max, spread: med === 0 ? 0 : (max - min) / Math.abs(med) };
}

export function binomial(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 1; i <= Math.min(k, n - k); i++) r = (r * (n - k + i)) / i;
  return Math.round(r);
}

/** The smallest p complete separation can give for these run counts. */
export function bestP(n: number, m: number): number {
  return 2 / binomial(n + m, n);
}

/**
 * Compare one metric between two builds. `lowerIsBetter` is true for costs
 * (late frames, CPU time, IPC sends), which is every metric the harness takes.
 */
export function compare(base: readonly number[], head: readonly number[], lowerIsBetter = true): Comparison {
  const b = summarize(base);
  const h = summarize(head);
  const delta = h.median - b.median;
  const deltaPct = b.median === 0 ? null : delta / Math.abs(b.median);
  const separated = base.length > 0 && head.length > 0 && (h.min > b.max || h.max < b.min);
  const p = separated ? bestP(base.length, head.length) : null;
  let verdict: Verdict;
  if (bestP(base.length, head.length) > ALPHA) verdict = "too-few-runs";
  else if (p === null || p > ALPHA) verdict = "same";
  else verdict = (h.median < b.median) === lowerIsBetter ? "better" : "worse";
  return { base: b, head: h, delta, deltaPct, p, verdict };
}

/** Frame pacing from rAF timestamps (ms) and the display's frame interval. */
export function framePacing(stamps: readonly number[], interval: number) {
  const gaps: number[] = [];
  for (let i = 1; i < stamps.length; i++) gaps.push(stamps[i] - stamps[i - 1]);
  let late = 0;
  let dropped = 0;
  for (const gap of gaps) {
    if (gap > interval * 1.5) {
      late++;
      dropped += Math.max(0, Math.round(gap / interval) - 1);
    }
  }
  return {
    frames: stamps.length,
    late,
    dropped,
    p95: gaps.length ? quantile(gaps, 0.95) : 0,
    worst: gaps.length ? Math.max(...gaps) : 0,
  };
}

/** The display's frame interval, from idle rAF gaps: their median. */
export function frameInterval(stamps: readonly number[]): number {
  const gaps: number[] = [];
  for (let i = 1; i < stamps.length; i++) gaps.push(stamps[i] - stamps[i - 1]);
  return median(gaps);
}
