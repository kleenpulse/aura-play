/**
 * The lines of a subtitle track, for every part of the interface that reads
 * them (the search window, Living subtitles, Previously, Ask the film).
 *
 * The backend reads one track at a time and a new request cancels the one in
 * flight. Readers asking for the same file and track therefore share a single
 * request here, so they never cancel each other.
 */
import { invoke } from "@tauri-apps/api/core";
import type { SubtitleLine } from "../components/subtitles/subtitleTypes";

export type SubtitleReader = "search" | "living" | "previously" | "ask";

interface Read {
  key: string;
  promise: Promise<SubtitleLine[]>;
  /** Who is waiting for this read. */
  readers: Set<SubtitleReader>;
}

/** The newest request. An older one is already cancelled by the backend, so nobody may join it. */
let current: Read | null = null;

function keyOf(path: string, trackId: number): string {
  return `${path}\n${trackId}`;
}

/**
 * Rejects with the backend's message. "Subtitle extraction cancelled" means a
 * request for another track took its place.
 */
export function requestSubtitleLines(path: string, trackId: number, reader: SubtitleReader): Promise<SubtitleLine[]> {
  const key = keyOf(path, trackId);
  if (current?.key === key) {
    current.readers.add(reader);
    return current.promise;
  }
  const read: Read = {
    key,
    readers: new Set([reader]),
    promise: invoke<SubtitleLine[]>("analyze_subtitle_track", { trackId }).finally(() => {
      if (current === read) current = null;
    }),
  };
  current = read;
  return read.promise;
}

/** Whether asking for this track now would cancel a read that another reader is waiting for. */
export function wouldCancelAnotherReader(path: string, trackId: number, reader: SubtitleReader): boolean {
  if (!current || current.key === keyOf(path, trackId)) return false;
  return [...current.readers].some((other) => other !== reader);
}
