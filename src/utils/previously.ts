/**
 * Previously, the controller: offers a recap to a viewer who comes back to a
 * film, has one made from the subtitle lines of the part they watched, plays
 * its clips and then returns to where they left off (rules in
 * `previouslyPlan.ts`).
 *
 * It runs from the player's own state poll (`previouslyOnPoll`). While a
 * recap is playing the poll says so, and the features that record or steer a
 * viewing (Ghosts, Cut files) are not shown those polls: the jumps are the
 * recap's, not the viewer's. The film's history entry keeps the place the
 * viewer left off at until the playhead is back there.
 *
 * Nothing is sent anywhere until the viewer asks for a recap. Switched off,
 * the feature asks for nothing and offers nothing.
 */
import { invoke } from "@tauri-apps/api/core";
import { showOsd } from "../hooks/useOsd";
import { getEffectiveLocale } from "../i18n";
import { ghostsExpectJump } from "./ghosts";
import { estimatePosition, type ClockSample } from "./livingSubsPlan";
import {
  ARRIVE_TIMEOUT_MS,
  OFFER_SEC,
  canRecapAt,
  clipStep,
  linesBefore,
  pickTrack,
  worthOffering,
  type Moment,
  type RecapTrack,
} from "./previouslyPlan";
import { previouslyText } from "./previouslyText";
import { requestSubtitleLines, wouldCancelAnotherReader } from "./subtitleLines";

const STORAGE_KEY = "l-mpv-previously";
/** A timer is set only for a clip end this close; the next poll covers the rest. */
const TIMER_REACH_MS = 1200;
/** While another reader's subtitle read is in flight, look again this often, this many times. */
const TURN_WAIT_MS = 250;
const TURN_TRIES = 20;
/** The playhead counts as back when it is this close to where the viewer left off. */
const HOME_BEFORE_SEC = 1;
const HOME_AFTER_SEC = 3;

export type PreviouslyPhase = "idle" | "reading" | "playing";
export type KeyState = "unknown" | "none" | "saved" | "env";

export interface PreviouslySnapshot {
  enabled: boolean;
  /** Seconds the viewer was away, while the offer of a recap is up. */
  offerAway: number | null;
  phase: PreviouslyPhase;
  /** The clip that is playing, how many there are, and what this one means. */
  index: number;
  count: number;
  note: string;
  keyState: KeyState;
  /** A film is open and far enough in for a recap. */
  canRecap: boolean;
}

/** The fields of the player's polled state that Previously reads. */
export interface PreviouslyPollState {
  path: string;
  position: number;
  duration: number;
  paused: boolean;
  speed: number;
  current_sid: string;
  has_video: boolean;
  video_track?: boolean;
}

interface ReturnInfo {
  position: number;
  away_sec: number;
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

let snapshot: PreviouslySnapshot = {
  enabled,
  offerAway: null,
  phase: "idle",
  index: 0,
  count: 0,
  note: "",
  keyState: "unknown",
  canRecap: false,
};
const listeners = new Set<() => void>();

function publish(patch: Partial<PreviouslySnapshot>): void {
  const keys = Object.keys(patch) as (keyof PreviouslySnapshot)[];
  if (keys.every((key) => snapshot[key] === patch[key])) return;
  snapshot = { ...snapshot, ...patch };
  listeners.forEach((listener) => listener());
}

export function subscribePreviously(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getPreviouslySnapshot(): PreviouslySnapshot {
  return snapshot;
}

/** The film that is open; empty when there is none. */
let filePath = "";
let position = 0;
let duration = 0;
let paused = false;
let currentSid = 0;
let clock: ClockSample | null = null;

/** What the backend said about the viewer's return, until the film's length is known. */
let returned: ReturnInfo | null = null;
let returnTicket = 0;
let offerUntil = 0;

/** Counts recaps asked for, so one the viewer gave up on is not played when it arrives. */
let ticket = 0;
let moments: Moment[] = [];
let index = 0;
/** The playhead has been seen inside the clip it was sent to. */
let arrived = false;
let sentAt = 0;
/** Where the viewer left off: the recap ends there. */
let resumeAt = 0;
/** After a recap: the time by which the playhead should be back there; 0 when it is, or was never sent. */
let homeBy = 0;
let timer: number | undefined;

function wakePoll(): void {
  // While paused the player polls once a second; a change should not wait for that.
  window.dispatchEvent(new Event("l-mpv-force-poll"));
}

function say(text: string): void {
  showOsd(text, { icon: "info", durationMs: 3200 });
}

function release(): void {
  homeBy = 0;
  void invoke("previously_release").catch(() => undefined);
}

/** Ends whatever is going on without moving the playhead. */
function settle(): void {
  ticket += 1;
  window.clearTimeout(timer);
  moments = [];
  index = 0;
  arrived = false;
  publish({ phase: "idle", index: 0, count: 0, note: "" });
}

function leaveFilm(): void {
  const held = snapshot.phase === "playing" || homeBy > 0;
  if (snapshot.phase === "reading") void invoke("previously_cancel").catch(() => undefined);
  settle();
  // The backend lets go of the entry itself when the next film is opened; this covers closing one.
  if (held) release();
  returnTicket += 1;
  returned = null;
  filePath = "";
  position = 0;
  duration = 0;
  clock = null;
  publish({ offerAway: null, canRecap: false });
}

function askReturn(path: string): void {
  const mine = ++returnTicket;
  invoke<ReturnInfo | null>("previously_return", { path })
    .then((info) => {
      if (mine !== returnTicket || path !== filePath || !info) return;
      returned = info;
    })
    .catch(() => undefined);
}

/** Puts the offer up once, when the film's length is known, and takes it down after a while. */
function offer(): void {
  const now = performance.now();
  if (returned && duration > 0) {
    const info = returned;
    returned = null;
    if (snapshot.phase === "idle" && worthOffering(info.away_sec, info.position, duration)) {
      offerUntil = now + OFFER_SEC * 1000;
      publish({ offerAway: info.away_sec });
    }
  }
  if (snapshot.offerAway !== null && now >= offerUntil) publish({ offerAway: null });
}

function go(next: number): void {
  index = next;
  arrived = false;
  sentAt = performance.now();
  window.clearTimeout(timer);
  publish({ index: next, note: moments[next].note });
  // The jump is the recap's doing; the viewer's ghost must not record it as theirs.
  ghostsExpectJump();
  void invoke("seek_absolute", { seconds: moments[next].start }).catch(() => undefined);
  wakePoll();
}

/** Returns to where the viewer left off. The history entry is let go once the playhead is there. */
function finish(): void {
  if (snapshot.phase !== "playing") return;
  settle();
  homeBy = performance.now() + ARRIVE_TIMEOUT_MS;
  ghostsExpectJump();
  void invoke("seek_absolute", { seconds: resumeAt }).catch(() => undefined);
  say(previouslyText().back);
  wakePoll();
}

function advance(): void {
  if (index + 1 < moments.length) go(index + 1);
  else finish();
}

/** Keeps the recap moving: the next clip when this one ends, and no recap once the viewer steers. */
function follow(): void {
  const moment = moments[index];
  const step = clipStep(moment, position, arrived);
  if (step === "inside") {
    arrived = true;
    window.clearTimeout(timer);
    if (!clock || clock.paused || !(clock.speed > 0)) return;
    const waitMs = ((moment.end - estimatePosition(clock, performance.now())) / clock.speed) * 1000;
    if (waitMs > TIMER_REACH_MS) return;
    const at = index;
    timer = window.setTimeout(() => {
      if (snapshot.phase === "playing" && index === at) advance();
    }, Math.max(0, waitMs));
    return;
  }
  if (step === "ended") {
    advance();
    return;
  }
  if (step === "wait" && performance.now() - sentAt <= ARRIVE_TIMEOUT_MS) return;
  // The viewer went somewhere else: the film is theirs again, from where they are.
  settle();
  release();
}

/** After a recap: true until the playhead is back where the viewer left off. */
function comingHome(): boolean {
  if (homeBy === 0) return false;
  const back = position >= resumeAt - HOME_BEFORE_SEC && position <= resumeAt + HOME_AFTER_SEC;
  if (!back && performance.now() < homeBy) return true;
  release();
  return false;
}

/**
 * Called with every polled player state, before the features that record or
 * steer a viewing. Returns true while the playhead is the recap's: those
 * features are then not shown the poll.
 */
export function previouslyOnPoll(state: PreviouslyPollState): boolean {
  // Switched off, the feature touches nothing.
  if (!enabled) return false;
  // A song has no story to bring back, even when it carries a cover picture and lyrics.
  const path = state.has_video && state.video_track !== false ? state.path : "";
  if (path !== filePath) {
    leaveFilm();
    filePath = path;
    if (filePath) askReturn(filePath);
  }
  if (!filePath) return false;
  position = state.position;
  duration = state.duration;
  paused = state.paused;
  const sid = Number(state.current_sid);
  currentSid = Number.isInteger(sid) && sid > 0 ? sid : 0;
  clock = { position: state.position, at: performance.now(), speed: state.speed, paused: state.paused };
  publish({ canRecap: canRecapAt(position, duration) });
  offer();
  if (snapshot.phase === "playing") {
    follow();
    // A recap that just ended sent the playhead home; it is on its way.
    return snapshot.phase === "playing" || homeBy > 0;
  }
  return comingHome();
}

/** Where playback is now; the polled position may be a second old while paused. */
async function positionNow(): Promise<number> {
  try {
    const state = await invoke<{ position: number }>("get_playback_state");
    if (Number.isFinite(state.position)) return state.position;
  } catch {
    // The polled position will do.
  }
  return position;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function fail(text: string): void {
  settle();
  say(text);
}

async function make(mine: number, path: string, until: number): Promise<void> {
  const stale = () => mine !== ticket || path !== filePath;
  const text = previouslyText();
  try {
    const tracks = await invoke<RecapTrack[]>("get_tracks");
    if (stale()) return;
    const track = pickTrack(tracks ?? [], currentSid);
    if (track === null) {
      fail(text.noText);
      return;
    }
    // The backend reads one track at a time: asking now could cancel a read another reader waits for.
    for (let tries = 0; tries < TURN_TRIES && wouldCancelAnotherReader(path, track, "previously"); tries++) {
      await sleep(TURN_WAIT_MS);
      if (stale()) return;
    }
    const all = await requestSubtitleLines(path, track, "previously");
    if (stale()) return;
    if (all.length === 0) {
      fail(text.noText);
      return;
    }
    const lines = linesBefore(all, until);
    const reply = await invoke<{ moments: Moment[] }>("previously_recap", {
      until,
      language: getEffectiveLocale(),
      lines,
    });
    if (stale()) return;

    const now = await positionNow();
    if (stale()) return;
    // The viewer may have gone back while the recap was made: nothing ahead of them is shown.
    const playable = reply.moments.filter((moment) => moment.end <= now + 0.001);
    if (playable.length === 0) {
      fail(text.failed("PreviouslyBadAnswer"));
      return;
    }
    // The entry is held before the first jump, so no save in between can move it.
    await invoke("previously_hold", { path, position: now });
    if (stale()) {
      release();
      return;
    }
    resumeAt = now;
    moments = playable;
    publish({ phase: "playing", count: playable.length });
    if (paused) void invoke("set_pause", { paused: false }).catch(() => undefined);
    go(0);
  } catch (error) {
    if (stale()) return;
    const code = String(error);
    fail(code.includes("PreviouslyTooLittle") ? text.tooLittle : text.failed(code));
  }
}

/**
 * The one action of the feature: starts a recap of the story so far. While
 * one is being made it gives up waiting, and while one plays it skips to
 * where the viewer left off.
 */
export function recapNow(): void {
  const text = previouslyText();
  if (snapshot.phase === "playing") {
    finish();
    return;
  }
  if (snapshot.phase === "reading") {
    void invoke("previously_cancel").catch(() => undefined);
    settle();
    return;
  }
  if (!enabled) {
    say(text.isOff);
    return;
  }
  if (!filePath) {
    say(text.tooEarly);
    return;
  }
  const mine = ++ticket;
  const path = filePath;
  // While paused the polled position may be a second old, and the viewer may just have moved.
  void positionNow().then((at) => {
    if (mine !== ticket || path !== filePath || snapshot.phase !== "idle") return;
    if (!canRecapAt(at, duration)) {
      say(text.tooEarly);
      return;
    }
    publish({ offerAway: null, phase: "reading" });
    void make(mine, path, at);
  });
}

export function dismissOffer(): void {
  publish({ offerAway: null });
}

export function setPreviouslyEnabled(next: boolean): void {
  if (enabled === next) return;
  if (!next) {
    // A recap in progress ends where the viewer left off, not in the middle of a clip.
    if (snapshot.phase === "playing") finish();
    else if (snapshot.phase === "reading") void invoke("previously_cancel").catch(() => undefined);
    leaveFilm();
  }
  enabled = next;
  writeEnabled();
  publish({ enabled });
  showOsd(next ? previouslyText().on : previouslyText().off, { icon: "info", durationMs: 2200 });
  wakePoll();
}

export function togglePreviously(): void {
  setPreviouslyEnabled(!enabled);
}

export function isPreviouslyEnabled(): boolean {
  return enabled;
}

/** Asks where the key comes from; the key itself never reaches the interface. */
export function refreshKeyState(): void {
  invoke<KeyState>("previously_key_state")
    .then((state) => publish({ keyState: state === "saved" || state === "env" ? state : "none" }))
    .catch(() => publish({ keyState: "none" }));
}

/** Stores the key. Resolves to what to tell the viewer when it could not be stored. */
export async function saveKey(key: string): Promise<string | null> {
  try {
    await invoke("previously_set_key", { key });
  } catch (error) {
    const text = previouslyText();
    return String(error).includes("PreviouslyKeyInvalid") ? text.keyInvalid : text.keyStoreFailed;
  }
  refreshKeyState();
  return null;
}

export async function removeKey(): Promise<void> {
  await invoke("previously_clear_key").catch(() => undefined);
  refreshKeyState();
}
