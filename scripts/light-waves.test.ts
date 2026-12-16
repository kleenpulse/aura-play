// The horizon glow's and silk ribbon's inputs, read from a song's map
// (src/components/player/nowplaying/visualizers/lightWaves.ts).
import { describe, expect, test } from "bun:test";
import { anticipatedFrame, DRIVE, fillWindow, lightTimeline, sampleChannel, WINDOW_TEXELS } from "../src/components/player/nowplaying/visualizers/lightWaves";
import type { SongMap } from "../src/utils/songAnalysis";

const FPS = 40;
const BANDS = 32;

/** Silence, then from `hitAt` seconds a loud bass, then silence again after `until`. */
function songWithHit(seconds: number, hitAt: number, until: number): SongMap {
  const frames = seconds * FPS;
  const data = new Uint8Array(frames * BANDS);
  for (let frame = 0; frame < frames; frame++) {
    const t = frame / FPS;
    const loud = t >= hitAt && t < until;
    for (let band = 0; band < BANDS; band++) data[frame * BANDS + band] = loud ? (band < 7 ? 230 : 60) : 4;
  }
  return { fps: FPS, bands: BANDS, frames, data, onset: new Float32Array(frames) };
}

describe("the light's timeline", () => {
  test("each channel reaches DRIVE on the song's loud part and rests near 0 in silence", () => {
    const timeline = lightTimeline(songWithHit(4, 1, 3));
    const at = (channel: Float32Array, t: number) => sampleChannel(channel, FPS, t);
    expect(at(timeline.low, 2)).toBeCloseTo(DRIVE, 1);
    expect(at(timeline.rms, 2)).toBeCloseTo(DRIVE, 1);
    expect(at(timeline.low, 0.5)).toBeLessThan(0.05);
    // The hit's start is an onset; its steady middle is not.
    expect(Math.max(...timeline.onset.slice(FPS - 1, FPS + 3))).toBeGreaterThan(0.5);
    expect(at(timeline.onset, 2)).toBe(0);
  });

  test("outside the song is silence", () => {
    const timeline = lightTimeline(songWithHit(2, 0, 2));
    expect(sampleChannel(timeline.rms, FPS, -1)).toBe(0);
    expect(sampleChannel(timeline.rms, FPS, 5)).toBe(0);
  });
});

describe("reading ahead", () => {
  test("the anticipation rises before the hit arrives", () => {
    const timeline = lightTimeline(songWithHit(4, 2, 3));
    const calm = anticipatedFrame(timeline, 1.5);
    const before = anticipatedFrame(timeline, 1.9);
    expect(calm.anticipation).toBeLessThan(0.05);
    expect(before.anticipation).toBeGreaterThan(0.3);
    // The level itself has not risen yet.
    expect(before.level).toBeLessThan(before.anticipation);
  });

  test("the window runs from just behind to just ahead, lows in red, level in alpha", () => {
    const timeline = lightTimeline(songWithHit(4, 2, 3));
    const out = fillWindow(timeline, 1.9, new Uint8Array(WINDOW_TEXELS * 4));
    // The left edge is still silence; the right edge already holds the hit.
    expect(out[0]).toBeLessThan(15);
    expect(out[(WINDOW_TEXELS - 1) * 4]).toBeGreaterThan(DRIVE * 255 - 20);
    expect(out[(WINDOW_TEXELS - 1) * 4 + 3]).toBeGreaterThan(DRIVE * 255 - 20);
  });
});
