/**
 * Aura: what "previous" does.
 *
 * Upstream always went to the previous file. Here, once a set share of the
 * film or song has played, "previous" starts it again from the beginning.
 * A second press then finds the playhead near the start, under the share, and
 * goes to the previous file, so no timer is needed to tell the two apart.
 *
 * One timer is needed for another case. The previous file may open where the
 * viewer once left it, past the share, and the next press would then start
 * that file again. So for a short while after a jump back, a press keeps
 * walking back, whatever the new file's position.
 *
 * The share is the viewer's to set, and the rule can be switched off, which
 * gives upstream's behaviour back. Every way to ask for "previous" (the
 * control bar, the mini player, the float window, the shortcut) comes through
 * `goPrevious`, so they all follow the same rule.
 */
import { invoke } from "@tauri-apps/api/core";
import { showOsd } from "../hooks/useOsd";
import { previousRestartText } from "./previousRestartText";

const STORAGE_KEY = "l-mpv-previous-restart";

export const DEFAULT_PERCENT = 10;
export const MIN_PERCENT = 1;
export const MAX_PERCENT = 99;

/** After a jump to the previous file, a press this soon goes back once more. */
export const WALK_BACK_MS = 3000;

/** This close to its end a film counts as ended; the backend uses the same margin. */
const ENDED_MARGIN_SEC = 0.3;

export interface PreviousRestart {
  /** Off: "previous" always goes to the previous file. */
  enabled: boolean;
  /** How much must have played, in percent of the length, for a restart. */
  percent: number;
}

interface FilmState {
  position: number;
  duration: number;
  eof_reached?: boolean;
}

const DEFAULTS: PreviousRestart = { enabled: true, percent: DEFAULT_PERCENT };

/** A stored or typed share, as a whole percent within the allowed range. */
export function cleanPercent(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_PERCENT;
  return Math.min(MAX_PERCENT, Math.max(MIN_PERCENT, Math.round(value)));
}

export function getPreviousRestart(): PreviousRestart {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as Partial<Record<keyof PreviousRestart, unknown>> | null;
    if (!stored || typeof stored !== "object") return { ...DEFAULTS };
    return {
      enabled: typeof stored.enabled === "boolean" ? stored.enabled : DEFAULTS.enabled,
      percent: cleanPercent(stored.percent),
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function setPreviousRestart(next: PreviousRestart): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ enabled: next.enabled, percent: cleanPercent(next.percent) }));
  } catch {
    // Storage may be unavailable; the defaults then apply.
  }
  window.dispatchEvent(new Event("l-mpv-settings-changed"));
}

/** Whether "previous" starts this film again, or goes to the previous file. */
export function restartsFirst(position: number, duration: number, setting: PreviousRestart): boolean {
  if (!setting.enabled) return false;
  // A stream with no known length has no share to measure.
  if (!Number.isFinite(position) || !Number.isFinite(duration) || duration <= 0) return false;
  return position * 100 >= duration * cleanPercent(setting.percent);
}

/** When "previous" last went to the previous file, on the page's clock. */
let wentBackAt: number | null = null;

async function restart(state: FilmState): Promise<void> {
  const ended = state.eof_reached === true || state.position >= state.duration - ENDED_MARGIN_SEC;
  // A film stopped at its end would stay stopped at the start; unpausing an
  // ended film is the backend's own "from the start, playing". Otherwise the
  // viewer's pause is left as it is.
  if (ended) await invoke("set_pause", { paused: false });
  else await invoke("seek_absolute", { seconds: 0 });
  window.dispatchEvent(new Event("l-mpv-force-poll"));
  showOsd(previousRestartText().restarted, { icon: "repeat" });
}

/** The one way to ask for "previous". Rejects when the backend refuses, as `playlist_prev` did. */
export async function goPrevious(): Promise<void> {
  const setting = getPreviousRestart();
  const walkingBack = wentBackAt !== null && performance.now() - wentBackAt <= WALK_BACK_MS;
  if (setting.enabled && !walkingBack) {
    // When the position can't be read, "previous" does what it always did.
    const state = await invoke<FilmState>("get_playback_state").catch(() => null);
    if (state && restartsFirst(state.position, state.duration, setting)) {
      await restart(state);
      return;
    }
  }
  await invoke("playlist_prev");
  // Set only when the jump was made: a refusal (no previous file) starts no walk.
  wentBackAt = performance.now();
}
