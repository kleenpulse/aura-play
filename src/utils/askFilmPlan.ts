/**
 * Ask the film, the rules: what counts as a question and which subtitle
 * lines go with it. Nothing here touches the player, so every rule can be
 * tested alone.
 */
import { linesBefore, type RecapLine } from "./previouslyPlan";

export const MIN_QUESTION_CHARS = 3;
export const MAX_QUESTION_CHARS = 300;

/** A place in the film that shows the answer. */
export interface Place {
  /** Where to jump to, in seconds of the film. */
  at: number;
  /** What is there, in the model's words. */
  note: string;
  /** What is said there, in the film's own words. */
  quote: string;
}

/** The question as it is sent: one line, without spaces around it. */
export function cleanQuestion(text: string): string {
  return text.split(/\s+/).filter(Boolean).join(" ").slice(0, MAX_QUESTION_CHARS);
}

export function canAsk(text: string): boolean {
  return cleanQuestion(text).length >= MIN_QUESTION_CHARS;
}

/**
 * The lines an answer may be made from: those that had left the screen by
 * `until`, or all of them when the viewer asks about the whole film
 * (`until` null). Without that, nothing after the viewer's position is sent.
 */
export function linesToAsk(lines: readonly RecapLine[], until: number | null): RecapLine[] {
  return linesBefore(lines, until ?? Number.POSITIVE_INFINITY);
}
