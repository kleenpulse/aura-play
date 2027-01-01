/**
 * What the upscaling filter is doing with the open film. The backend reads it
 * (src-tauri/src/upscale/live_state.rs) and useUpscaleLive keeps it up to date.
 */
import { useSyncExternalStore } from "react";

export type FrameSize = [width: number, height: number];

export interface UpscaleLive {
  /** All but "stopped" come from the backend: see withVerdict. */
  phase: "off" | "preparing" | "on" | "failed" | "unchanged" | "stopped";
  /** The film's size, and the size upscaling makes of it. */
  film: FrameSize | null;
  result: FrameSize | null;
  /** Frames the film needs per second. 0 when there is nothing to judge. */
  wanted_fps: number;
  /** Frames of this film that came too late for the screen. */
  dropped: number;
  /** The film leaves the filter just as it came. */
  untouched: boolean;
}

export const UPSCALE_IDLE: UpscaleLive = { phase: "off", film: null, result: null, wanted_fps: 0, dropped: 0, untouched: false };

let live = UPSCALE_IDLE;
const listeners = new Set<() => void>();

export function getUpscaleLive(): UpscaleLive {
  return live;
}

export function setUpscaleLive(next: UpscaleLive): void {
  live = next;
  for (const listener of listeners) listener();
}

export function useUpscaleLiveState(): UpscaleLive {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, getUpscaleLive);
}

/** Looks in a row at an untouched film, a second apart. On a busy computer the first few may come before the first upscaled picture. */
export const UNTOUCHED_LOOKS = 5;

/** mpv drops a filter that failed and plays on without a word, so its silence has to tell. */
export function withVerdict(seen: UpscaleLive, untouchedLooks: number): UpscaleLive {
  return untouchedLooks >= UNTOUCHED_LOOKS ? { ...seen, phase: "stopped", result: null } : seen;
}

export type UpscaleNews = "preparing" | "ready" | "failed" | "unchanged" | "stopped";

/** What to tell the user, if anything. A film whose engine is ready starts without a word. */
export function newsOf(before: UpscaleLive, after: UpscaleLive): UpscaleNews | null {
  const sameFilm = String(before.film) === String(after.film);
  if (after.phase === "off" || (sameFilm && before.phase === after.phase)) return null;
  if (after.phase === "on") return sameFilm && before.phase === "preparing" ? "ready" : null;
  return after.phase;
}

/** The share of frames that never reached the screen between two looks. Null when it cannot be told. */
export function lostShare(before: UpscaleLive, after: UpscaleLive, seconds: number): number | null {
  const lost = after.dropped - before.dropped;
  if (before.phase !== "on" || after.phase !== "on" || lost < 0 || seconds <= 0) return null;
  if (!before.wanted_fps || before.wanted_fps !== after.wanted_fps) return null;
  return Math.min(1, lost / (after.wanted_fps * seconds));
}
