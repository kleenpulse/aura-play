/**
 * The up-next rail: a wheel of picture cards at the right of the picture, one
 * for each film in the queue, the playing one in front with its time left.
 * Here: whether the rail is up, which part of a long queue it shows, and what
 * each card says.
 */
import { useSyncExternalStore } from "react";
import type { PlaylistItem } from "../contexts/PlayerStateContext";
import { stem } from "./library";

// ─── Up or not ─────────────────────────────────────────

let open = false;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isUpNextOpen(): boolean {
  return open;
}

export function setUpNextOpen(next: boolean) {
  if (open === next) return;
  open = next;
  for (const listener of listeners) listener();
}

export function toggleUpNext() {
  setUpNextOpen(!open);
}

/** Stays as the viewer left it until the app closes. */
export function useUpNextOpen(): boolean {
  return useSyncExternalStore(subscribe, isUpNextOpen);
}

// ─── Which cards ───────────────────────────────────────

/** A long queue is not mounted whole: the rail shows a run around the playing film. */
export const RAIL_MAX = 60;
/** How many earlier films that run keeps. */
export const RAIL_BEFORE = 12;

export function railItems(playlist: readonly PlaylistItem[], max = RAIL_MAX, before = RAIL_BEFORE): PlaylistItem[] {
  if (playlist.length <= max) return [...playlist];
  const current = Math.max(0, playlist.findIndex((item) => item.current));
  const start = Math.min(Math.max(0, current - before), playlist.length - max);
  return playlist.slice(start, start + max);
}

/** The file's name without its extension. */
export function railTitle(item: Pick<PlaylistItem, "title" | "filename">): string {
  return stem(item.title || item.filename);
}

// ─── What a card says ──────────────────────────────────

export type CardLine =
  | { kind: "left"; seconds: number }
  | { kind: "watched" }
  | { kind: "length"; seconds: number }
  | { kind: "none" };

export interface CardFacts {
  line: CardLine;
  /** How far in the film is, 0 to 1, for the card's line. 0 draws none. */
  share: number;
}

export interface Progress {
  position: number;
  duration: number;
}

/** Past this share a film counts as watched, as it does in the library. */
const WATCHED_PERCENT = 90;
/** Under this share a film counts as not started. */
const STARTED_PERCENT = 0.5;

/**
 * `live` is the playing film's place now. `history` is where an earlier
 * viewing stopped. `length` is the file's running time.
 */
export function cardFacts(input: {
  live?: Progress | null;
  history?: (Progress & { progress_percent: number }) | null;
  length?: number;
}): CardFacts {
  const { live, history, length = 0 } = input;
  if (live) {
    if (live.duration > 0) {
      const position = Math.min(Math.max(0, live.position), live.duration);
      return { line: { kind: "left", seconds: live.duration - position }, share: position / live.duration };
    }
    return { line: { kind: "none" }, share: 0 };
  }
  if (history && history.progress_percent >= WATCHED_PERCENT) return { line: { kind: "watched" }, share: 0 };
  if (history && history.progress_percent >= STARTED_PERCENT && history.duration > 0) {
    return {
      line: { kind: "left", seconds: Math.max(0, history.duration - history.position) },
      share: Math.min(1, history.progress_percent / 100),
    };
  }
  return length > 0 ? { line: { kind: "length", seconds: length }, share: 0 } : { line: { kind: "none" }, share: 0 };
}

/** Time left as whole hours, minutes and seconds: under a minute only seconds, over it no seconds. */
export function leftParts(seconds: number): { hours: number; minutes: number; seconds: number } {
  const left = Math.max(0, Math.round(seconds));
  if (left < 60) return { hours: 0, minutes: 0, seconds: left };
  const minutes = Math.round(left / 60);
  return { hours: Math.floor(minutes / 60), minutes: minutes % 60, seconds: 0 };
}

// ─── Where the wheel rests ─────────────────────────────

/** The scroll offset that puts a card at the middle of the rail. */
export function centredTop(cardTop: number, cardHeight: number, listHeight: number): number {
  return Math.max(0, cardTop - (listHeight - cardHeight) / 2);
}

/** The card an arrow key moves to: one step, stopping at the ends. */
export function stepCard(at: number, count: number, direction: -1 | 1): number {
  if (count <= 0) return -1;
  if (at < 0) return direction > 0 ? 0 : count - 1;
  return Math.min(count - 1, Math.max(0, at + direction));
}
