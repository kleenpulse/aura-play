/**
 * Previously, the rules: when a recap is offered, which subtitle track and
 * lines it is made from, and how the playhead is followed through its clips.
 * Nothing here touches the player, so every rule can be tested alone.
 */

/** A recap is offered to a viewer who was away from the film at least this long: a night. */
export const AWAY_MIN_SEC = 8 * 3600;
/** ... who had watched at least this much of it ... */
export const MIN_WATCHED_SEC = 300;
/** ... and has at least this much left. */
export const MIN_LEFT_SEC = 120;
/** How long the offer stays up. */
export const OFFER_SEC = 20;
/** A recap asked for by hand needs this much film behind the playhead. */
export const MIN_RECAP_AT_SEC = 120;
/** A seek may land this far before the clip it was sent to. */
export const BEFORE_CLIP_SEC = 1.5;
/** A poll may see the playhead this far past a clip's end before the next clip is sent for. */
export const PAST_CLIP_SEC = 3;
/** A seek that has not arrived after this long is taken for lost. */
export const ARRIVE_TIMEOUT_MS = 5000;

/** A stretch of the film to play, and what it means for the story. */
export interface Moment {
  start: number;
  end: number;
  note: string;
}

/** One subtitle line as it is sent for a recap. */
export interface RecapLine {
  start: number;
  end: number;
  text: string;
}

/** The fields of a track that choosing one needs. */
export interface RecapTrack {
  id: number;
  type: string;
  codec: string;
}

export function worthOffering(awaySec: number, position: number, duration: number): boolean {
  return awaySec >= AWAY_MIN_SEC && position >= MIN_WATCHED_SEC && duration - position >= MIN_LEFT_SEC;
}

export function canRecapAt(position: number, duration: number): boolean {
  return duration > 0 && position >= MIN_RECAP_AT_SEC && position < duration;
}

/** Subtitles stored as pictures have no text to read. */
function isPicture(codec: string): boolean {
  return /pgs|dvd|dvb|vobsub|xsub/i.test(codec);
}

/**
 * The subtitle track the recap is made from: the one on screen when it has
 * text, otherwise the first one that has. Null when the film has none.
 */
export function pickTrack(tracks: readonly RecapTrack[], currentSid: number): number | null {
  const readable = tracks.filter((track) => track.type === "sub" && !isPicture(track.codec));
  const current = readable.find((track) => track.id === currentSid);
  return (current ?? readable[0])?.id ?? null;
}

/** The lines that had left the screen by `until`. Nothing later is ever sent. */
export function linesBefore(lines: readonly RecapLine[], until: number): RecapLine[] {
  const before: RecapLine[] = [];
  for (const line of lines) {
    if (!(line.end <= until) || !line.text.trim()) continue;
    before.push({ start: line.start, end: line.end, text: line.text });
  }
  return before;
}

/**
 * Where the playhead is in relation to the clip it was sent to:
 * - "wait": the seek has not arrived yet;
 * - "inside": the clip is playing;
 * - "ended": it ran past the clip's end, so the next one is due;
 * - "left": it is somewhere else, which only the viewer can have done.
 */
export type ClipStep = "wait" | "inside" | "ended" | "left";

export function clipStep(moment: Moment, position: number, arrived: boolean): ClipStep {
  if (position >= moment.start - BEFORE_CLIP_SEC && position < moment.end) return "inside";
  if (!arrived) return "wait";
  return position >= moment.end && position <= moment.end + PAST_CLIP_SEC ? "ended" : "left";
}

/** How long the viewer was away, as the largest whole unit: days from two days on, hours below. */
export function awayAmount(awaySec: number): { unit: "hours" | "days"; count: number } {
  const hours = Math.floor(awaySec / 3600);
  if (hours < 48) return { unit: "hours", count: Math.max(1, hours) };
  return { unit: "days", count: Math.floor(hours / 24) };
}
