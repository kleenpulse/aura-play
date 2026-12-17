/** How the big volume number moves: a kick per volume step, on a spring that rests at 0. */

/** The squash the number starts from, so it springs into place when it appears. */
export const NUMBER_ENTER_STRETCH = -0.45;

const MAX_KICK_SPEED = 9;

/**
 * The spring speed after a volume step of `delta` points is added to `speed`.
 * Louder kicks the number bigger, quieter kicks it smaller, and a bigger step
 * kicks harder. Fast wheel turns add up, but only to a limit.
 */
export function kickSpeed(speed: number, delta: number): number {
  if (delta === 0) return speed;
  const kick = Math.sign(delta) * (3 + Math.min(Math.abs(delta), 30) * 0.12);
  return Math.max(-MAX_KICK_SPEED, Math.min(MAX_KICK_SPEED, speed + kick));
}

/**
 * The digits to draw. A 1 is drawn with the capital I, which in the app's
 * fonts is a plain bar; their own 1 carries a flag. Screen readers get the
 * real number from the label on the indicator.
 */
export function numberText(volume: number): string {
  return String(Math.round(volume)).replace(/1/g, "I");
}

/** The number's size at rest: it grows a little with the volume it shows. */
export function restScale(volume: number): number {
  return 0.9 + 0.2 * (Math.max(0, Math.min(150, volume)) / 150);
}

/** Width and height for a spring offset of `stretch`. Height moves further than width, so the number wobbles. */
export function numberPose(stretch: number, volume: number): { x: number; y: number } {
  const rest = restScale(volume);
  return {
    x: rest * Math.max(0.4, 1 + stretch * 0.55),
    y: rest * Math.max(0.4, 1 + stretch),
  };
}
