/**
 * Living subtitles, the controller: the interface draws the captions of a
 * text subtitle track itself, so each line can have its own size, colour and
 * side (see `livingSubsPlan.ts`).
 *
 * It runs from the player's own state poll (`livingSubsOnPoll`). The poll
 * comes about ten times a second, which is too coarse for a caption, so
 * between two polls the film's position is carried forward on a clock and a
 * timer fires at the next line's start or end.
 *
 * The player keeps drawing the track until the lines are read, and whenever
 * the track is one this feature leaves alone (no text, or its own layout).
 */
import { invoke } from "@tauri-apps/api/core";
import { showOsd } from "../hooks/useOsd";
import { requestElasticEnvelope } from "./elasticEnvelope";
import {
  activeAt,
  buildCues,
  estimatePosition,
  hasOwnLayout,
  nextChange,
  type ClockSample,
  type LivingCue,
  type Loudness,
  type Sides,
  type SubLine,
} from "./livingSubsPlan";
import { livingSubsText } from "./livingSubsText";
import { requestSubtitleLines, wouldCancelAnotherReader } from "./subtitleLines";

const STORAGE_KEY = "l-mpv-living-subs";
const RETRY_AFTER_MS = 1500;
/** The subtitle delay can be changed at any time; look again this often. */
const DELAY_CHECK_MS = 2000;
/** A timer is set only for a change this close; the next poll covers the rest. */
const TIMER_REACH_MS = 1200;

export type LivingSubsStatus = "off" | "waiting" | "reading" | "ready" | "noText" | "ownLayout";

export interface LivingSubsSnapshot {
  enabled: boolean;
  status: LivingSubsStatus;
  /** The cues on screen now, oldest first. */
  active: LivingCue[];
}

/** The fields of the player's polled state that Living subtitles reads. */
export interface LivingSubsPollState {
  path: string;
  position: number;
  paused: boolean;
  speed: number;
  current_aid: string;
  current_sid: string;
}

interface SoundSidesReply {
  window_sec: number;
  sides: number[];
}

function readEnabled(): boolean {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as { enabled?: unknown } | null;
    return stored?.enabled === true;
  } catch {
    return false;
  }
}

function writeEnabled(): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ enabled }));
  } catch {
    // Storage may be unavailable; the setting then lasts for this session only.
  }
}

let enabled = readEnabled();

const NONE: LivingCue[] = [];
let snapshot: LivingSubsSnapshot = { enabled, status: enabled ? "waiting" : "off", active: NONE };
const listeners = new Set<() => void>();

function publish(patch: Partial<LivingSubsSnapshot>): void {
  const keys = Object.keys(patch) as (keyof LivingSubsSnapshot)[];
  if (keys.every((key) => snapshot[key] === patch[key])) return;
  snapshot = { ...snapshot, ...patch };
  listeners.forEach((listener) => listener());
}

export function subscribeLivingSubs(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getLivingSubsSnapshot(): LivingSubsSnapshot {
  return snapshot;
}

/** File and subtitle track the lines belong to; empty when there are none. */
let trackKey = "";
let trackRequest = 0;
let trackRetryAt = 0;
let lines: SubLine[] | null = null;
let cues: LivingCue[] | null = null;

/** File and audio track last asked for, and the one the loudness and sides in hand belong to. */
let soundKey = "";
let soundDataFor = "";
let soundRequest = 0;
let soundRetryAt = 0;
let loudness: Loudness | null = null;
let sides: Sides | null = null;

let subDelay = 0;
let delayCheckedAt = 0;
let clock: ClockSample | null = null;
let timer: number | undefined;
/** Whether the player has been told to stop drawing the track; unknown until the first word. */
let takenOver: boolean | undefined;
/** Set by a toggle: the next outcome is worth an on-screen message. */
let announce = false;

function takeOver(active: boolean): void {
  if (takenOver === active) return;
  takenOver = active;
  void invoke("set_living_subs_takeover", { active }).catch(() => {
    // Ask again at the next chance.
    takenOver = undefined;
  });
}

function say(text: string, durationMs = 2400): void {
  if (announce) showOsd(text, { icon: "subtitles", durationMs });
  announce = false;
}

function rebuild(): void {
  cues = lines ? buildCues(lines, loudness, sides) : null;
  tick();
}

function forgetTrack(): void {
  trackRequest += 1;
  trackKey = "";
  lines = null;
  cues = null;
  window.clearTimeout(timer);
  takeOver(false);
  publish({ active: NONE });
}

function forgetSound(): void {
  soundRequest += 1;
  soundKey = "";
  soundDataFor = "";
  loudness = null;
  sides = null;
}

function loadTrack(key: string, path: string, sid: number): void {
  forgetTrack();
  trackKey = key;
  const ticket = trackRequest;
  publish({ status: "reading" });
  const slow = window.setTimeout(() => {
    if (ticket === trackRequest && announce) showOsd(livingSubsText().reading, { icon: "subtitles", durationMs: 2200 });
  }, 600);
  requestSubtitleLines(path, sid, "living")
    .then((result: SubLine[]) => {
      if (ticket !== trackRequest) return;
      if (!result.length) {
        publish({ status: "noText" });
        say(livingSubsText().noText, 3200);
        return;
      }
      if (hasOwnLayout(result)) {
        publish({ status: "ownLayout" });
        say(livingSubsText().ownLayout, 3200);
        return;
      }
      lines = result;
      announce = false;
      // Ask for the sound again: this track may have sounds to place where the last one had none.
      soundKey = "";
      publish({ status: "ready" });
      rebuild();
      takeOver(true);
    })
    .catch((error) => {
      if (ticket !== trackRequest) return;
      if (/cancel/i.test(String(error))) {
        // A read of another track took the turn: ask again shortly, once nobody else is reading.
        trackKey = "";
        trackRetryAt = performance.now() + RETRY_AFTER_MS;
        publish({ status: "waiting" });
        return;
      }
      publish({ status: "noText" });
      say(livingSubsText().noText, 3200);
    })
    .finally(() => window.clearTimeout(slow));
}

function loadSound(key: string, path: string, aid: string): void {
  soundRequest += 1;
  soundKey = key;
  if (soundDataFor !== key) {
    // Another file or audio track: what is in hand describes a different sound.
    soundDataFor = key;
    loudness = null;
    sides = null;
  }
  const ticket = soundRequest;
  const track = Number(aid);
  if (!Number.isInteger(track)) return;
  const retry = (error: unknown) => {
    if (ticket !== soundRequest || !String(error).includes("TaskCancelled")) return;
    soundKey = "";
    soundRetryAt = performance.now() + RETRY_AFTER_MS;
  };

  requestElasticEnvelope(path, track)
    .then((envelope) => {
      if (ticket !== soundRequest) return;
      loudness = { levels: envelope.levels, windowSec: envelope.window_sec };
      rebuild();
    })
    .catch(retry);

  // The second pass is only worth running when the track has sounds to place.
  if (!cues?.some((cue) => cue.kind !== "speech")) return;
  invoke<SoundSidesReply>("get_sound_sides", { path, aid: track })
    .then((reply) => {
      if (ticket !== soundRequest) return;
      sides = { sides: reply.sides, windowSec: reply.window_sec };
      rebuild();
    })
    .catch(retry);
}

function checkDelay(now: number): void {
  if (now - delayCheckedAt < DELAY_CHECK_MS) return;
  delayCheckedAt = now;
  invoke<number>("get_sub_delay")
    .then((delay) => {
      if (!Number.isFinite(delay) || delay === subDelay) return;
      subDelay = delay;
      tick();
    })
    .catch(() => undefined);
}

function sameCues(a: readonly LivingCue[], b: readonly LivingCue[]): boolean {
  return a.length === b.length && a.every((cue, index) => cue === b[index]);
}

/** Shows what is due now and sets a timer for the next change. */
function tick(): void {
  window.clearTimeout(timer);
  if (!cues || !clock || snapshot.status !== "ready") {
    publish({ active: NONE });
    return;
  }
  // A positive delay shows every line later, so the track's own time runs behind the film's.
  const time = estimatePosition(clock, performance.now()) - subDelay;
  const active = activeAt(cues, time);
  if (!sameCues(active, snapshot.active)) publish({ active: active.length ? active : NONE });

  if (clock.paused || !(clock.speed > 0)) return;
  const next = nextChange(cues, time);
  if (next === null) return;
  const waitMs = ((next - time) / clock.speed) * 1000;
  if (waitMs <= TIMER_REACH_MS) timer = window.setTimeout(tick, Math.max(0, waitMs) + 2);
}

/**
 * Called with every polled player state, before anything rewrites its speed:
 * the clock needs the speed the film is really playing at.
 */
export function livingSubsOnPoll(state: LivingSubsPollState): void {
  // Switched off, the feature touches nothing: the player draws its subtitles as it always did.
  if (!enabled) return;
  const now = performance.now();
  clock = { position: state.position, at: now, speed: state.speed, paused: state.paused };

  const sid = Number(state.current_sid);
  if (!state.path || !Number.isInteger(sid) || sid <= 0) {
    if (trackKey || takenOver !== false) forgetTrack();
    if (state.path) say(livingSubsText().needsTrack, 2600);
    publish({ status: "waiting" });
    return;
  }

  const key = `${state.path}\n${sid}`;
  if (key !== trackKey) {
    // The lines in hand belong to another track.
    if (trackKey) forgetTrack();
    // The search window may be reading a different track: asking now would cancel its read, so wait a poll.
    if (now >= trackRetryAt && !wouldCancelAnotherReader(state.path, sid, "living")) loadTrack(key, state.path, sid);
    else publish({ status: "waiting" });
  }

  if (cues && key === trackKey) {
    const sound = `${state.path}\n${state.current_aid}`;
    if (sound !== soundKey && now >= soundRetryAt) loadSound(sound, state.path, state.current_aid);
    checkDelay(now);
  }
  tick();
}

function wakePoll(): void {
  // While paused the player polls once a second; a change should not wait for that.
  window.dispatchEvent(new Event("l-mpv-force-poll"));
}

export function setLivingSubsEnabled(next: boolean): void {
  if (enabled === next) return;
  enabled = next;
  writeEnabled();
  if (enabled) {
    announce = true;
    trackRetryAt = 0;
    soundRetryAt = 0;
    publish({ enabled: true, status: "waiting" });
    showOsd(livingSubsText().on, { icon: "subtitles" });
  } else {
    announce = false;
    forgetTrack();
    forgetSound();
    clock = null;
    void invoke("cancel_sound_sides").catch(() => undefined);
    publish({ enabled: false, status: "off", active: NONE });
    showOsd(livingSubsText().off, { icon: "subtitles" });
  }
  wakePoll();
}

export function toggleLivingSubs(): void {
  setLivingSubsEnabled(!enabled);
}

export function isLivingSubsEnabled(): boolean {
  return enabled;
}
