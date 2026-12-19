/**
 * Living subtitles, the plan: what each line of a subtitle track becomes.
 *
 * Everything here is worked out from what the film already carries: the text
 * of the track, how loud each quarter second of the sound is, and which side
 * it leans to. A spoken line grows with a shout and shrinks with a whisper, a
 * named speaker keeps one colour through the film, and a sound caption such
 * as "[door slams]" goes to the side the sound is on.
 */

/** A line of the track, as the subtitle analysis returns it. */
export interface SubLine {
  start: number;
  end: number;
  text: string;
  actor?: string;
  /** An ASS position or alignment override, for example `\pos(120,450)` or `an8`. */
  position?: string;
  effect?: string;
}

export type CueKind = "speech" | "sound" | "music";

export interface LivingCue {
  id: number;
  start: number;
  end: number;
  kind: CueKind;
  /** The text to show; a speaker's name is taken out of it. */
  text: string;
  /** Empty when the track does not say who speaks. */
  speaker: string;
  /** The speaker's number in order of first appearance, -1 when unknown. */
  voice: number;
  /** Show the name: the speaker changed, or spoke again after a while. */
  showName: boolean;
  /** Size against a line at the film's usual speaking level. */
  scale: number;
  /** -1 left, 0 middle, 1 right. */
  side: -1 | 0 | 1;
  /** The track asks for this line at the top of the picture. */
  top: boolean;
}

/** Loudness per window: 0 is -90 dBFS or quieter, one step is half a decibel. */
export interface Loudness {
  levels: ArrayLike<number>;
  windowSec: number;
}

/** Side per window: -100 all left, 0 middle, 100 all right. */
export interface Sides {
  sides: ArrayLike<number>;
  windowSec: number;
}

export const MIN_SCALE = 0.76;
export const MAX_SCALE = 1.4;
/** Within this many decibels of the usual level a line keeps its size. */
const STEADY_DB = 2;
/** The size reaches its limit this many decibels past the steady band. */
const FULL_DB = 10;
/** Only the start of a long line is measured; the rest is other people's sound. */
const MEASURE_SEC = 4;
/** A sound has a side from this lean on. A 3.5 dB difference between the channels is about 20. */
const SIDE_LEAN = 20;
/** With fewer measured spoken lines than this, "usual" means nothing yet. */
const MIN_LINES_FOR_USUAL = 4;
/** A track with more placed or animated lines than this keeps its own layout. */
const OWN_LAYOUT_SHARE = 0.05;
const OWN_LAYOUT_MIN = 3;
const MAX_ACTIVE = 4;
/** After this long without a word, a speaker is named again. */
const NAME_AGAIN_SEC = 8;
/** No line stays up longer than this, so the search for active lines can stop. */
const MAX_CUE_SEC = 30;

const BRACKETED = /\[[^\]]*\]|\([^)]*\)|（[^）]*）|［[^］]*］/gu;
const HAS_WORD = /[\p{L}\p{N}]/u;
const MUSIC_MARK = /[♪♫♬]/u;
/** "JOHN: Come in." The name is in capitals, so "Note: ..." is not a speaker. */
const NAMED = /^\s*-?\s*(\p{Lu}[\p{Lu}\p{N} .'’-]{1,23}):\s+(\S[\s\S]*)$/u;

export interface Classified {
  kind: CueKind;
  speaker: string;
  text: string;
}

/** Sorts a line into speech, a sound or music, and finds the speaker when the track names one. */
export function classifyLine(rawText: string, actor?: string): Classified {
  const text = rawText.replace(/\r/g, "").trim();
  if (MUSIC_MARK.test(text) || /^#[\s\S]+#$/u.test(text)) {
    return { kind: "music", speaker: "", text };
  }
  if (BRACKETED.test(text)) {
    BRACKETED.lastIndex = 0;
    if (!HAS_WORD.test(text.replace(BRACKETED, ""))) return { kind: "sound", speaker: "", text };
  }
  BRACKETED.lastIndex = 0;

  const named = NAMED.exec(text);
  const fromActor = actor?.trim() ?? "";
  if (named && /\p{Lu}.*\p{Lu}/u.test(named[1])) {
    return { kind: "speech", speaker: fromActor || named[1].trim(), text: named[2].trim() };
  }
  return { kind: "speech", speaker: fromActor, text };
}

/** Tracks that place or animate their own lines (signs, karaoke) are left to the player. */
export function hasOwnLayout(lines: readonly SubLine[]): boolean {
  let placed = 0;
  for (const line of lines) {
    if ((line.position && /\\(pos|move|org)/.test(line.position)) || line.effect?.trim()) placed += 1;
  }
  return placed >= Math.max(OWN_LAYOUT_MIN, Math.ceil(lines.length * OWN_LAYOUT_SHARE));
}

function windowRange(length: number, windowSec: number, start: number, end: number): [number, number] {
  const from = Math.max(0, Math.floor(start / windowSec));
  const to = Math.min(length, Math.max(from + 1, Math.ceil(Math.min(end, start + MEASURE_SEC) / windowSec)));
  return [from, to];
}

/** How loud a line is: the mean of the louder half of its windows, in level steps. */
export function lineLoudness(loudness: Loudness, start: number, end: number): number | null {
  const [from, to] = windowRange(loudness.levels.length, loudness.windowSec, start, end);
  if (to <= from) return null;
  const levels: number[] = [];
  for (let index = from; index < to; index++) levels.push(loudness.levels[index]);
  levels.sort((a, b) => b - a);
  const kept = levels.slice(0, Math.ceil(levels.length / 2));
  return kept.reduce((sum, level) => sum + level, 0) / kept.length;
}

/** How loud a sound is: its loudest window. A bang is short, and the quiet after it is not part of it. */
export function peakLoudness(loudness: Loudness, start: number, end: number): number | null {
  const [from, to] = windowRange(loudness.levels.length, loudness.windowSec, start, end);
  if (to <= from) return null;
  let peak = 0;
  for (let index = from; index < to; index++) peak = Math.max(peak, loudness.levels[index]);
  return peak;
}

/** Size for a line that is `deltaDb` louder (or, negative, quieter) than usual. */
export function scaleFor(deltaDb: number): number {
  if (!Number.isFinite(deltaDb)) return 1;
  const past = Math.min(Math.abs(deltaDb) - STEADY_DB, FULL_DB);
  if (past <= 0) return 1;
  const share = past / FULL_DB;
  const scale = deltaDb > 0 ? 1 + share * (MAX_SCALE - 1) : 1 - share * (1 - MIN_SCALE);
  return Number(scale.toFixed(2));
}

/** Which side a sound is on. Only its loudest moments count, so the quiet after a bang does not pull it back. */
export function sideOf(sides: Sides, loudness: Loudness | null, start: number, end: number): -1 | 0 | 1 {
  const [from, to] = windowRange(sides.sides.length, sides.windowSec, start, end);
  if (to <= from) return 0;
  let floor = -Infinity;
  if (loudness && loudness.windowSec === sides.windowSec) {
    let peak = -Infinity;
    for (let index = from; index < to && index < loudness.levels.length; index++) {
      peak = Math.max(peak, loudness.levels[index]);
    }
    // Within 6 dB of the loudest window.
    floor = peak - 12;
  }
  let sum = 0;
  let count = 0;
  for (let index = from; index < to; index++) {
    if (loudness && index < loudness.levels.length && loudness.levels[index] < floor) continue;
    sum += sides.sides[index];
    count += 1;
  }
  if (count === 0) return 0;
  const lean = sum / count;
  return lean <= -SIDE_LEAN ? -1 : lean >= SIDE_LEAN ? 1 : 0;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Builds the cues of a track, in the order they start. Loudness and sides may come later; without them every line is plain. */
export function buildCues(lines: readonly SubLine[], loudness: Loudness | null, sides: Sides | null): LivingCue[] {
  const voices = new Map<string, number>();
  const drafts: { cue: LivingCue; loud: number | null }[] = [];

  for (const line of lines) {
    if (!(line.end > line.start) || !Number.isFinite(line.start) || !Number.isFinite(line.end)) continue;
    const { kind, speaker, text } = classifyLine(line.text, line.actor);
    if (!text) continue;
    let voice = -1;
    if (speaker) {
      const key = speaker.toLocaleLowerCase();
      voice = voices.get(key) ?? voices.size;
      voices.set(key, voice);
    }
    drafts.push({
      cue: {
        id: 0,
        start: line.start,
        end: line.end,
        kind,
        text,
        speaker,
        voice,
        showName: false,
        scale: 1,
        side: kind !== "speech" && sides ? sideOf(sides, loudness, line.start, line.end) : 0,
        top: Boolean(line.position && /\\?an[789]/.test(line.position)),
      },
      loud: !loudness
        ? null
        : kind === "speech"
          ? lineLoudness(loudness, line.start, line.end)
          : peakLoudness(loudness, line.start, line.end),
    });
  }

  const spoken = drafts.filter((draft) => draft.cue.kind === "speech" && draft.loud !== null).map((draft) => draft.loud!);
  if (spoken.length >= MIN_LINES_FOR_USUAL) {
    const usual = median(spoken);
    for (const draft of drafts) {
      // One level step is half a decibel.
      if (draft.loud !== null) draft.cue.scale = scaleFor((draft.loud - usual) / 2);
    }
  }

  const cues = drafts.map((draft) => draft.cue).sort((a, b) => a.start - b.start || a.end - b.end);
  let lastSpoken: LivingCue | null = null;
  cues.forEach((cue, index) => {
    cue.id = index;
    if (cue.kind !== "speech") return;
    cue.showName =
      cue.voice >= 0 && (lastSpoken?.voice !== cue.voice || cue.start - lastSpoken.end > NAME_AGAIN_SEC);
    lastSpoken = cue;
  });
  return cues;
}

/** Index of the last cue that starts at or before `time`, -1 when there is none. */
function lastStarted(cues: readonly LivingCue[], time: number): number {
  let low = 0;
  let high = cues.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (cues[middle].start <= time) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

/** The cues on screen at `time`, oldest first. */
export function activeAt(cues: readonly LivingCue[], time: number): LivingCue[] {
  const active: LivingCue[] = [];
  for (let index = lastStarted(cues, time); index >= 0 && active.length < MAX_ACTIVE; index--) {
    const cue = cues[index];
    if (time - cue.start > MAX_CUE_SEC) break;
    if (cue.end > time) active.push(cue);
  }
  return active.reverse();
}

/** The next moment after `time` at which the set of cues on screen changes, or null. */
export function nextChange(cues: readonly LivingCue[], time: number): number | null {
  let next = Infinity;
  const started = lastStarted(cues, time);
  if (started + 1 < cues.length) next = cues[started + 1].start;
  for (const cue of activeAt(cues, time)) next = Math.min(next, cue.end);
  return Number.isFinite(next) ? next : null;
}

/** A reading of the player's clock. */
export interface ClockSample {
  position: number;
  /** `performance.now()` when the reading was taken. */
  at: number;
  speed: number;
  paused: boolean;
}

/** The poll comes about every 100 ms; never run further ahead of it than this. */
const MAX_AHEAD_SEC = 1.5;

/** Where the film is now, carried forward from the last reading. */
export function estimatePosition(sample: ClockSample, now: number): number {
  if (sample.paused || !(sample.speed > 0)) return sample.position;
  const since = Math.min(Math.max((now - sample.at) / 1000, 0), MAX_AHEAD_SEC);
  return sample.position + since * sample.speed;
}
