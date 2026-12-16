/**
 * The island: the Wanheda dynamic island's media equalizer, brought over as
 * it is. (Its card's glow was the first backdrop; the horizon glow in
 * lightWaves.ts has taken its place.)
 *
 * - Island bars: the pill's equalizer. Four bars, the spectrum in four bands
 *   spaced like hearing; each bar keeps an auto-gain (its recent floor and
 *   ceiling) and is stretched across that span, so the hats dance as hard as
 *   the kick. Bars snap up and drop fast.
 *
 * The island reads an AnalyserNode; here the map is read instead.
 */
import type { Visual, VisualFrame, VisualizerDef } from "./types";

// ─── Levels (the island's lib/media/levels.ts) ─────────

export const BARS = 4;
/** Where a bar rests: silence, a pause, or no music. */
export const REST = 0.18;
/**
 * The map's 32 bands (25 Hz up, log-spaced) in four groups: the kick
 * (to ~85 Hz), bass and low mids (~280 Hz), mids (~1.2 kHz), and the highs
 * where the hats live (~6 kHz). Above that, as the island, nothing is read.
 */
export const GROUPS = [0, 6, 12, 19, 27] as const;

/** Each group as 0–1: mostly its peak, so a hit is not averaged away. */
export function groupLevels(bands: ArrayLike<number>, edges: readonly number[] = GROUPS): number[] {
  const out: number[] = [];
  for (let group = 0; group + 1 < edges.length; group++) {
    const from = edges[group];
    const to = Math.min(bands.length, edges[group + 1]);
    let sum = 0;
    let peak = 0;
    for (let index = from; index < to; index++) {
      const value = bands[index] ?? 0;
      sum += value;
      if (value > peak) peak = value;
    }
    out.push(to > from ? 0.65 * peak + (0.35 * sum) / (to - from) : 0);
  }
  return out;
}

/** Per bar: the recent floor and ceiling it is stretched between. */
export type Gain = { lo: number[]; hi: number[] };

export function newGain(bars = BARS): Gain {
  return { lo: Array.from({ length: bars }, () => 1), hi: Array.from({ length: bars }, () => 0) };
}

/** Narrowest span a bar is stretched over: below it, near-silence would turn into full-height noise. */
const MIN_SPAN = 0.12;

/**
 * Stretches each level across its bar's recent range. The ceiling jumps to a
 * new peak and sinks slowly; the floor drops to a new low and creeps up. A
 * gentle curve then lifts the middle. Updates `gain` in place.
 */
export function autoGain(gain: Gain, levels: readonly number[]): number[] {
  return levels.map((value, index) => {
    const hi = Math.max(value, (gain.hi[index] ?? 0) * 0.992 + value * 0.008);
    const lo = Math.min(value, (gain.lo[index] ?? 1) * 0.985 + value * 0.015);
    gain.hi[index] = hi;
    gain.lo[index] = lo;
    const span = Math.max(MIN_SPAN, hi - lo);
    const t = Math.min(1, Math.max(0, (value - lo) / span));
    return t ** 0.7;
  });
}

/** A bar's next height: snaps up, drops quickly, never below its rest. */
export function easeBar(previous: number, target: number, rise = 0.85, fall = 0.28): number {
  const t = Math.max(REST, Math.min(1, REST + target * (1 - REST)));
  return previous + (t - previous) * (t > previous ? rise : fall);
}

// ─── Island bars ───────────────────────────────────────

/** Still heights for reduced motion: reads as an equalizer, never as four dots. */
const STILL = [0.55, 0.9, 0.45, 0.7] as const;

function islandBars(canvas: HTMLCanvasElement): Visual | null {
  const context = canvas.getContext("2d");
  if (!context) return null;
  let width = 0;
  let height = 0;
  let dpr = 1;
  const gain = newGain();
  let heights: number[] = Array.from({ length: BARS }, () => REST);
  return {
    resize(nextWidth, nextHeight, nextDpr) {
      [width, height, dpr] = [nextWidth, nextHeight, nextDpr];
    },
    draw(frame: VisualFrame) {
      if (frame.reduced) {
        heights = frame.playing ? [...STILL] : heights.map(() => REST);
      } else {
        const levels = frame.playing && frame.map ? autoGain(gain, groupLevels(frame.bands)) : [];
        heights = heights.map((value, index) => easeBar(value, levels[index] ?? 0));
      }
      // The island's proportions: bars as wide as the gaps, a sixth of the height each.
      const tall = Math.min(height, 46);
      const bar = Math.max(3, Math.round(tall * 0.19));
      const top = (height - tall) / 2;
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      context.clearRect(0, 0, width, height);
      context.fillStyle = "rgba(255, 255, 255, 0.85)";
      heights.forEach((value, index) => {
        const h = Math.max(bar, tall * value);
        context.beginPath();
        context.roundRect(index * bar * 2, top + (tall - h) / 2, bar, h, bar / 2);
        context.fill();
      });
      return frame.playing || heights.some((value) => value - REST > 0.002);
    },
    dispose() {},
  };
}

export const ISLAND_BARS: VisualizerDef = {
  id: "island",
  label: { en: "Island bars", ru: "Столбики острова" },
  placement: "strip",
  create: islandBars,
};
