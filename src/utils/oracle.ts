/**
 * The Oracle, the controller: keeps the film read a few minutes in front of
 * the playhead and says when the picture is softened (see `oraclePlan.ts`).
 *
 * It runs from the player's own state poll (`oracleOnPoll`). The backend
 * reads one chunk at a time and a new request replaces the one in flight, so
 * chunks are asked for one after another, nearest the playhead first. A seek
 * simply changes which chunk is nearest. The chunk the playhead is in or about
 * to enter is asked for as urgent; the rest are read in the background.
 *
 * The end of the film is read once, by a pass of its own, for a scene after
 * the credits. While the credits roll the viewer is told, for a short while,
 * that one may follow.
 *
 * Switched off, it asks for nothing, softens nothing and says nothing.
 */
import { invoke } from "@tauri-apps/api/core";
import { showOsd } from "../hooks/useOsd";
import { estimatePosition, type ClockSample } from "./livingSubsPlan";
import {
  HINT_SEC,
  creditsUrgent,
  isUrgent,
  joinRanges,
  jumpTarget,
  nextChunk,
  nextSoftenChange,
  sceneAhead,
  softenedAt,
  type CreditsFinding,
  type FlashRange,
} from "./oraclePlan";
import { oracleText } from "./oracleText";

const STORAGE_KEY = "l-mpv-oracle";
/** The chunk length the backend is expected to use; its answer carries the real one. */
const ASSUMED_CHUNK_SEC = 120;
/** After a request was replaced (the file is changing), wait this long before asking again. */
const RETRY_AFTER_MS = 2000;
/** After a chunk could not be read, wait longer. */
const RETRY_FAILED_MS = 15000;
/** A chunk that cannot be read this many times is skipped for this viewing. */
const MAX_FAILURES = 2;
/** A timer is set only for a change this close; the next poll covers the rest. */
const TIMER_REACH_MS = 1200;

export interface OracleSnapshot {
  enabled: boolean;
  /** The picture is softened now. */
  softening: boolean;
  /** Where a scene after the credits starts, while the hint about it is up. */
  sceneAt: number | null;
}

/** The fields of the player's polled state that The Oracle reads. */
export interface OraclePollState {
  path: string;
  position: number;
  duration: number;
  paused: boolean;
  speed: number;
  has_video: boolean;
  video_track?: boolean;
}

interface ScanReply {
  chunk_sec: number;
  chunks: Record<string, [number, number][]>;
}

interface CreditsReply {
  credits_start: number | null;
  scenes: [number, number][];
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

let snapshot: OracleSnapshot = { enabled, softening: false, sceneAt: null };
const listeners = new Set<() => void>();

function publish(patch: Partial<OracleSnapshot>): void {
  const keys = Object.keys(patch) as (keyof OracleSnapshot)[];
  if (keys.every((key) => snapshot[key] === patch[key])) return;
  snapshot = { ...snapshot, ...patch };
  listeners.forEach((listener) => listener());
}

export function subscribeOracle(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getOracleSnapshot(): OracleSnapshot {
  return snapshot;
}

/** The film the chunks below belong to; empty when there is none. */
let filePath = "";
let duration = 0;
let chunkSec = ASSUMED_CHUNK_SEC;
/** Chunks read so far, with the stretches of flashing found in each. */
let done = new Map<number, FlashRange[]>();
let ranges: FlashRange[] = [];
/** The chunk being read now, if any, and whether it was asked for as urgent. */
let pending: number | null = null;
let pendingUrgent = false;
let request = 0;
let retryAt = 0;
let failures = new Map<number, number>();
/** Nothing to read for this file: no picture, or not a local file. */
let blocked = false;
/** The viewer has been told that a part of this film could not be read. */
let toldUnchecked = false;

/** What the end of this film holds; null until it is read, and when it has no credits. */
let finding: CreditsFinding | null = null;
/** The read of the film's end: not asked for, in flight (and whether as urgent), or settled. */
let creditsRead: "idle" | "pending" | "done" = "idle";
let creditsAskedUrgent = false;
let creditsRequest = 0;
let creditsRetryAt = 0;
let creditsFailures = 0;
/** The scene the hint was last put up for, and when it comes down. */
let hintFor: number | null = null;
let hintUntil = 0;

let clock: ClockSample | null = null;
let timer: number | undefined;

function forgetFile(): void {
  request += 1;
  filePath = "";
  duration = 0;
  chunkSec = ASSUMED_CHUNK_SEC;
  done = new Map();
  ranges = [];
  pending = null;
  retryAt = 0;
  failures = new Map();
  blocked = false;
  toldUnchecked = false;
  creditsRequest += 1;
  finding = null;
  creditsRead = "idle";
  creditsRetryAt = 0;
  creditsFailures = 0;
  hintFor = null;
  clock = null;
  window.clearTimeout(timer);
  publish({ softening: false, sceneAt: null });
}

function read(chunk: number, urgent: boolean): void {
  request += 1;
  pending = chunk;
  pendingUrgent = urgent;
  const ticket = request;
  invoke<ScanReply>("scan_flashes", { path: filePath, chunk, urgent })
    .then((reply) => {
      if (ticket !== request) return;
      pending = null;
      if (reply.chunk_sec > 0) chunkSec = reply.chunk_sec;
      // The answer carries every chunk known for this film, also from earlier viewings.
      for (const [index, found] of Object.entries(reply.chunks)) done.set(Number(index), found);
      ranges = joinRanges(done.values());
      lookAhead();
      tick();
    })
    .catch((error) => {
      if (ticket !== request) return;
      pending = null;
      const code = String(error);
      if (code.includes("TaskCancelled")) {
        retryAt = performance.now() + RETRY_AFTER_MS;
      } else if (/Oracle(NoVideo|SourceUnavailable|ChunkOutOfRange)/.test(code)) {
        blocked = true;
      } else {
        const count = (failures.get(chunk) ?? 0) + 1;
        failures.set(chunk, count);
        // A part of the file that cannot be decoded must not stop the look-ahead for good.
        if (count >= MAX_FAILURES) {
          done.set(chunk, []);
          // Nothing will be softened there, and the viewer should know. Once is enough.
          if (!toldUnchecked) {
            toldUnchecked = true;
            showOsd(oracleText().unchecked, { icon: "sparkles", durationMs: 4000 });
          }
        }
        retryAt = performance.now() + RETRY_FAILED_MS;
      }
    });
}

/** Asks for the nearest chunk in front of the playhead that is not read yet. */
function lookAhead(): void {
  if (!clock || blocked || !filePath) return;
  const now = performance.now();
  if (now < retryAt) return;
  const position = estimatePosition(clock, now);
  const needed = nextChunk(position, duration, chunkSec, new Set(done.keys()));
  if (needed === null) return;
  const urgent = isUrgent(needed, position, chunkSec, clock.speed);
  // After a seek another chunk is nearest: asking for it replaces the read in flight.
  // So does a background read the playhead has caught up with.
  if (needed !== pending || (urgent && !pendingUrgent)) read(needed, urgent);
}

/** Sets the softening for this moment and a timer for the next change. */
function tick(): void {
  window.clearTimeout(timer);
  if (!clock) {
    publish({ softening: false });
    return;
  }
  const time = estimatePosition(clock, performance.now());
  publish({ softening: softenedAt(ranges, time, clock.speed) });

  if (clock.paused || !(clock.speed > 0)) return;
  const next = nextSoftenChange(ranges, time, clock.speed);
  if (next === null) return;
  const waitMs = ((next - time) / clock.speed) * 1000;
  if (waitMs <= TIMER_REACH_MS) timer = window.setTimeout(tick, Math.max(0, waitMs) + 2);
}

function readCredits(urgent: boolean): void {
  creditsRequest += 1;
  creditsRead = "pending";
  creditsAskedUrgent = urgent;
  const ticket = creditsRequest;
  invoke<CreditsReply>("scan_credits", { path: filePath, urgent })
    .then((reply) => {
      if (ticket !== creditsRequest) return;
      creditsRead = "done";
      finding =
        typeof reply.credits_start === "number"
          ? { creditsStart: reply.credits_start, scenes: reply.scenes }
          : null;
      hint();
    })
    .catch((error) => {
      if (ticket !== creditsRequest) return;
      const code = String(error);
      if (code.includes("TaskCancelled")) {
        creditsRead = "idle";
        creditsRetryAt = performance.now() + RETRY_AFTER_MS;
        return;
      }
      creditsFailures += 1;
      // Without a readable end there is simply no hint; nothing is said about it.
      if (/Oracle(NoVideo|SourceUnavailable)/.test(code) || creditsFailures >= MAX_FAILURES) {
        creditsRead = "done";
        return;
      }
      creditsRead = "idle";
      creditsRetryAt = performance.now() + RETRY_FAILED_MS;
    });
}

/** Asks once per film for what its end holds; at once when the end is near. */
function lookAtTheEnd(): void {
  if (!clock || blocked || !filePath || !(duration > 0) || creditsRead === "done") return;
  const urgent = creditsUrgent(clock.position, duration);
  if (creditsRead === "pending") {
    // A background read the playhead has caught up with is asked for again, as urgent.
    if (urgent && !creditsAskedUrgent) readCredits(true);
    return;
  }
  if (performance.now() < creditsRetryAt) return;
  readCredits(urgent);
}

/** Puts the hint up when the playhead enters the credits before a scene, and takes it down after a while. */
function hint(): void {
  const ahead = clock ? sceneAhead(finding, clock.position) : null;
  if (!ahead) {
    hintFor = null;
    publish({ sceneAt: null });
    return;
  }
  const now = performance.now();
  if (hintFor !== ahead[0]) {
    hintFor = ahead[0];
    hintUntil = now + HINT_SEC * 1000;
  }
  publish({ sceneAt: now < hintUntil ? ahead[0] : null });
}

/**
 * Called with every polled player state, before anything rewrites its speed:
 * the clock needs the speed the film is really playing at.
 */
export function oracleOnPoll(state: OraclePollState): void {
  // Switched off, the feature touches nothing.
  if (!enabled) return;
  // A song's cover is a picture too, but there is nothing in it to look ahead for.
  if (!state.path || !state.has_video || state.video_track === false) {
    if (filePath) {
      // Nothing here will ask for another read, so the last film's end need not be read to its finish.
      if (creditsRead === "pending") void invoke("cancel_credits_scan").catch(() => undefined);
      forgetFile();
    }
    return;
  }
  if (state.path !== filePath) {
    forgetFile();
    filePath = state.path;
  }
  duration = state.duration;
  clock = { position: state.position, at: performance.now(), speed: state.speed, paused: state.paused };
  lookAhead();
  tick();
  lookAtTheEnd();
  hint();
}

/** Goes to the scene the hint is about. */
export function goToScene(): void {
  const sceneAt = snapshot.sceneAt;
  if (sceneAt === null) return;
  hintUntil = 0;
  publish({ sceneAt: null });
  void invoke("seek_absolute", { seconds: jumpTarget(sceneAt) }).catch(() => undefined);
  window.dispatchEvent(new Event("l-mpv-force-poll"));
}

export function setOracleEnabled(next: boolean): void {
  if (enabled === next) return;
  enabled = next;
  writeEnabled();
  if (enabled) {
    publish({ enabled: true });
    showOsd(oracleText().on, { icon: "sparkles", durationMs: 2200 });
  } else {
    forgetFile();
    void invoke("cancel_flash_scan").catch(() => undefined);
    void invoke("cancel_credits_scan").catch(() => undefined);
    publish({ enabled: false, softening: false, sceneAt: null });
    showOsd(oracleText().off, { icon: "sparkles" });
  }
  // While paused the player polls once a second; a change should not wait for that.
  window.dispatchEvent(new Event("l-mpv-force-poll"));
}

export function toggleOracle(): void {
  setOracleEnabled(!enabled);
}

export function isOracleEnabled(): boolean {
  return enabled;
}
