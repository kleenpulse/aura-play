/**
 * Ask the film, the controller: takes a viewer's question about the film
 * that is open, has it answered from the film's subtitle lines, and keeps
 * the answer and the places it points to until the next question or the
 * next film (rules in `askFilmPlan.ts`).
 *
 * Nothing is sent anywhere until the viewer asks. Unless they choose to have
 * the whole film read, only the lines before their position are sent, so an
 * answer cannot give away what they have not watched.
 */
import { invoke } from "@tauri-apps/api/core";
import { getEffectiveLocale } from "../i18n";
import { canAsk, cleanQuestion, linesToAsk, type Place } from "./askFilmPlan";
import { askFilmText } from "./askFilmText";
import { pickTrack, type RecapTrack } from "./previouslyPlan";
import { requestSubtitleLines, wouldCancelAnotherReader } from "./subtitleLines";

/** While another reader's subtitle read is in flight, look again this often, this many times. */
const TURN_WAIT_MS = 250;
const TURN_TRIES = 20;

export type AskFilmPhase = "idle" | "asking" | "answered" | "failed";

export interface AskFilmSnapshot {
  phase: AskFilmPhase;
  /** The question the answer, or the failure, belongs to. */
  question: string;
  answer: string;
  places: Place[];
  /** What went wrong, in words. */
  problem: string;
  /** Read the whole film, not only the part already watched. */
  whole: boolean;
  /** The position the answer was read up to; null when the whole film was read. */
  until: number | null;
  /** Where the viewer was before the first jump to a place; null when they have not jumped. */
  cameFrom: number | null;
}

/** The fields of the player's state that asking reads. */
interface FilmState {
  path: string;
  position: number;
  current_sid: string;
}

/** A new question starts from this; the place the viewer came from outlives a question. */
const EMPTY = { phase: "idle" as const, question: "", answer: "", places: [], problem: "", until: null };

let snapshot: AskFilmSnapshot = { ...EMPTY, whole: false, cameFrom: null };
const listeners = new Set<() => void>();

function publish(patch: Partial<AskFilmSnapshot>): void {
  snapshot = { ...snapshot, ...patch };
  listeners.forEach((listener) => listener());
}

export function subscribeAskFilm(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getAskFilmSnapshot(): AskFilmSnapshot {
  return snapshot;
}

/** Counts questions, so an answer the viewer gave up on is not shown when it arrives. */
let ticket = 0;
/** The film the question on screen was asked about; empty when there is none. */
let askedPath = "";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function filmNow(): Promise<FilmState | null> {
  try {
    const state = await invoke<FilmState>("get_playback_state");
    return state && typeof state.path === "string" ? state : null;
  } catch {
    return null;
  }
}

/** Forgets the question, the answer and a wait in progress. The whole-film choice goes with them. */
function forget(): void {
  if (snapshot.phase === "asking") void invoke("ask_film_cancel").catch(() => undefined);
  ticket += 1;
  askedPath = "";
  publish({ ...EMPTY, whole: false, cameFrom: null });
}

/**
 * Called when the panel opens: an answer about another film is of no use,
 * and its places would be jumps into the wrong one.
 */
export async function syncAskFilm(): Promise<void> {
  if (!askedPath) return;
  const film = await filmNow();
  if (askedPath && film?.path !== askedPath) forget();
}

async function answer(mine: number, question: string, whole: boolean): Promise<void> {
  const stale = () => mine !== ticket;
  const text = askFilmText();
  const fail = (problem: string) => publish({ phase: "failed", problem });
  try {
    const film = await filmNow();
    if (stale()) return;
    if (!film?.path) {
      fail(text.noFilm);
      return;
    }
    const path = film.path;
    askedPath = path;
    // Back where they came from, or past it: there is no way back to offer any more.
    if (snapshot.cameFrom !== null && film.position >= snapshot.cameFrom - 1) publish({ cameFrom: null });
    const tracks = await invoke<RecapTrack[]>("get_tracks");
    if (stale()) return;
    const sid = Number(film.current_sid);
    const track = pickTrack(tracks ?? [], Number.isInteger(sid) && sid > 0 ? sid : 0);
    if (track === null) {
      fail(text.noText);
      return;
    }
    // The backend reads one track at a time: asking now could cancel a read another reader waits for.
    for (let tries = 0; tries < TURN_TRIES && wouldCancelAnotherReader(path, track, "ask"); tries++) {
      await sleep(TURN_WAIT_MS);
      if (stale()) return;
    }
    const all = await requestSubtitleLines(path, track, "ask");
    if (stale()) return;
    if (all.length === 0) {
      fail(text.noText);
      return;
    }
    // After a jump back to a place, the viewer has still watched up to where they came from.
    const until = whole ? null : Math.max(film.position, snapshot.cameFrom ?? 0);
    const reply = await invoke<{ answer: string; places: Place[] }>("ask_film", {
      question,
      until,
      language: getEffectiveLocale(),
      lines: linesToAsk(all, until),
    });
    if (stale()) return;
    publish({ phase: "answered", answer: reply.answer, places: reply.places ?? [], until });
  } catch (error) {
    if (stale()) return;
    const code = String(error);
    if (code.includes("AskTooLittle")) fail(text.tooLittle);
    else if (code.includes("AskNoQuestion")) fail(text.noQuestion);
    else fail(text.failed(code));
  }
}

/** Asks the question. While one is being answered, another is not taken. */
export function askFilm(typed: string): void {
  if (snapshot.phase === "asking") return;
  const question = cleanQuestion(typed);
  if (!canAsk(question)) {
    publish({ ...EMPTY, phase: "failed", question, problem: askFilmText().noQuestion });
    return;
  }
  const mine = ++ticket;
  publish({ ...EMPTY, phase: "asking", question });
  void answer(mine, question, snapshot.whole);
}

/** The viewer no longer waits for the answer. The question stays, to be changed or asked again. */
export function cancelAsk(): void {
  if (snapshot.phase !== "asking") return;
  ticket += 1;
  void invoke("ask_film_cancel").catch(() => undefined);
  publish({ phase: "idle" });
}

/** Takes down what went wrong, once it no longer holds (a key was added). The question stays. */
export function dismissAskProblem(): void {
  if (snapshot.phase === "failed") publish({ phase: "idle", problem: "" });
}

export function setAskWhole(whole: boolean): void {
  if (snapshot.whole !== whole) publish({ whole });
}

/** Takes the viewer to a place the answer points to, and remembers where they were. */
export async function goToPlace(place: Place): Promise<void> {
  const film = await filmNow();
  // Another film was opened since: the places are not places in this one.
  if (!film || film.path !== askedPath) {
    forget();
    return;
  }
  if (!snapshot.places.includes(place)) return;
  if (snapshot.cameFrom === null) publish({ cameFrom: film.position });
  await invoke("seek_absolute", { seconds: place.at }).catch(() => undefined);
  window.dispatchEvent(new Event("l-mpv-force-poll"));
}

/** Returns to where the viewer was before the first jump. */
export async function goBack(): Promise<void> {
  const to = snapshot.cameFrom;
  if (to === null) return;
  const film = await filmNow();
  if (!film || film.path !== askedPath) {
    forget();
    return;
  }
  publish({ cameFrom: null });
  await invoke("seek_absolute", { seconds: to }).catch(() => undefined);
  window.dispatchEvent(new Event("l-mpv-force-poll"));
}
