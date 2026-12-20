/**
 * The Oracle, the plan: which chunk of the film to read next, and when the
 * picture is softened. Pure functions; the controller is `oracle.ts`.
 *
 * The backend reads the picture in fixed chunks and returns the stretches of
 * rapid flashing it found in each. The look-ahead keeps a few minutes in
 * front of the playhead read, and the picture is softened from a moment
 * before a stretch to a moment after it.
 *
 * The backend also reads the end of the film once, for its credits and for
 * picture that comes back after them. While the credits roll, the viewer is
 * told that a scene may follow.
 */

/** A stretch of rapid flashing, in seconds of the film. */
export type FlashRange = readonly [start: number, end: number];

/** How far in front of the playhead the film is kept read. */
export const HORIZON_SEC = 240;
/**
 * The softening is on from this long before a stretch, in seconds of the
 * viewer's time, so it is fully there when the flashing starts.
 */
export const LEAD_SEC = 0.4;
/** It stays on this long after the last flash. */
export const TAIL_SEC = 0.6;
/** Stretches closer together than this are softened as one, so the picture does not pump. */
export const JOIN_GAP_SEC = 2;
/** A chunk the playhead reaches within this long, on the viewer's clock, has to be read now. */
export const URGENT_WITHIN_SEC = 20;

export function chunkOf(time: number, chunkSec: number): number {
  if (!(time > 0) || !(chunkSec > 0)) return 0;
  return Math.floor(time / chunkSec);
}

/**
 * The chunk to read next: the first one not read yet between the playhead and
 * the horizon. Null when everything in reach is read.
 */
export function nextChunk(
  position: number,
  duration: number,
  chunkSec: number,
  done: ReadonlySet<number>,
  horizonSec = HORIZON_SEC,
): number | null {
  if (!(chunkSec > 0) || !(duration > 0) || !Number.isFinite(position)) return null;
  const from = chunkOf(Math.max(0, position), chunkSec);
  // The last chunk that still holds film.
  const lastOfFilm = chunkOf(Math.max(0, duration - 0.001), chunkSec);
  const to = Math.min(lastOfFilm, chunkOf(Math.max(0, position) + horizonSec, chunkSec));
  for (let chunk = from; chunk <= to; chunk++) {
    if (!done.has(chunk)) return chunk;
  }
  return null;
}

/**
 * Whether a chunk has to be read at once: the playhead is in it or about to
 * enter it. Chunks further ahead are read in the background.
 */
export function isUrgent(chunk: number, position: number, chunkSec: number, speed = 1): boolean {
  const reach = URGENT_WITHIN_SEC * (speed > 1 ? speed : 1);
  return chunk * chunkSec <= Math.max(0, position) + reach;
}

/** Every stretch from every chunk, in order, with overlapping and close ones joined. */
export function joinRanges(chunks: Iterable<readonly FlashRange[]>, gapSec = JOIN_GAP_SEC): FlashRange[] {
  const all: [number, number][] = [];
  for (const ranges of chunks) {
    for (const [start, end] of ranges) {
      if (Number.isFinite(start) && Number.isFinite(end) && end >= start) all.push([start, end]);
    }
  }
  all.sort((a, b) => a[0] - b[0]);
  const joined: [number, number][] = [];
  for (const range of all) {
    const last = joined[joined.length - 1];
    if (last && range[0] - last[1] <= gapSec) last[1] = Math.max(last[1], range[1]);
    else joined.push([range[0], range[1]]);
  }
  return joined;
}

/** The lead in seconds of the film: a film played faster reaches the flashing sooner. */
function leadFor(speed: number): number {
  return LEAD_SEC * (speed > 1 ? speed : 1);
}

/** Whether the picture is softened at `time`. `ranges` are joined and in order. */
export function softenedAt(ranges: readonly FlashRange[], time: number, speed = 1): boolean {
  const lead = leadFor(speed);
  return ranges.some(([start, end]) => time >= start - lead && time <= end + TAIL_SEC);
}

/** The next moment after `time` at which the softening goes on or off, or null. */
export function nextSoftenChange(ranges: readonly FlashRange[], time: number, speed = 1): number | null {
  const lead = leadFor(speed);
  let next: number | null = null;
  for (const [start, end] of ranges) {
    for (const edge of [start - lead, end + TAIL_SEC]) {
      if (edge > time && (next === null || edge < next)) next = edge;
    }
  }
  return next;
}

/** Where the picture sits in the player's area, in percent of that area. */
export interface PictureBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

const WHOLE_AREA: PictureBox = { left: 0, top: 0, width: 100, height: 100 };

/**
 * The picture's box from the player's layout: the area's size and the bars
 * around the picture, all in the same unit. Without a usable layout the whole
 * area is taken.
 */
export function pictureBox(
  layout: { w: number; h: number; mt: number; mb: number; ml: number; mr: number } | null,
): PictureBox {
  if (!layout || !(layout.w > 0) || !(layout.h > 0)) return WHOLE_AREA;
  const bar = (value: number) => (Number.isFinite(value) && value > 0 ? value : 0);
  const [top, bottom, left, right] = [bar(layout.mt), bar(layout.mb), bar(layout.ml), bar(layout.mr)];
  const width = layout.w - left - right;
  const height = layout.h - top - bottom;
  if (!(width > 0) || !(height > 0)) return WHOLE_AREA;
  return {
    left: (left / layout.w) * 100,
    top: (top / layout.h) * 100,
    width: (width / layout.w) * 100,
    height: (height / layout.h) * 100,
  };
}

/** What the end of a film holds: where its credits start, and the picture that comes back after. */
export interface CreditsFinding {
  creditsStart: number;
  /** Scenes after the credits started, oldest first, in seconds of the film. */
  scenes: readonly FlashRange[];
}

/** A scene this close is as good as on screen: nothing more is said about it. */
export const SCENE_NEAR_SEC = 3;
/** How long the hint stays up, on the viewer's clock. */
export const HINT_SEC = 15;
/** A jump lands this long before the scene, so its first moment is not lost. */
export const JUMP_BEFORE_SEC = 1;
/** With this much of the film left or less, its end is read at once: the longest tail and a minute. */
export const CREDITS_URGENT_WITHIN_SEC = 960;

/**
 * The scene the viewer would miss by leaving at `time`: the next one, while
 * the credits roll. Before the credits and during a scene there is none.
 */
export function sceneAhead(finding: CreditsFinding | null, time: number): FlashRange | null {
  if (!finding || !(time >= finding.creditsStart)) return null;
  for (const scene of finding.scenes) {
    // While a scene plays, the next one waits for the credits to come back.
    if (time >= scene[0] - SCENE_NEAR_SEC && time < scene[1]) return null;
    if (scene[0] > time) return scene;
  }
  return null;
}

/** Where a jump to a scene lands. */
export function jumpTarget(sceneStart: number): number {
  return Math.max(0, sceneStart - JUMP_BEFORE_SEC);
}

/** The end of the film is near enough that reading it cannot wait in the background. */
export function creditsUrgent(position: number, duration: number): boolean {
  return duration > 0 && duration - position <= CREDITS_URGENT_WITHIN_SEC;
}
