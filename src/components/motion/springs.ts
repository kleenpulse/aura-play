/**
 * Springs for Aura's motion: one damped spring stepped in script (for things
 * that follow the pointer), the same spring written as a CSS `linear()` easing
 * (for things CSS animates on its own), and a rubber band.
 *
 * The approach and several of the numbers follow Liquid Glass UI by Bilal
 * Abdullah Gürşen (MIT, https://github.com/bilalgursen/liquid-glass), whose
 * pull numbers in turn come from Glass HQ's liquid-glass (MIT).
 */

/** A spring's state: where it is and how fast it is moving. */
export type Spring = { x: number; v: number };

/** `omega`: speed in rad/s. `zeta`: damping ratio; below 1 it overshoots. */
export type SpringParams = { omega: number; zeta: number };

/** A spring resting at `x`. */
export const spring = (x = 0): Spring => ({ x, v: 0 });

/**
 * Moves `s` toward `target` by `dt` seconds, solved exactly so a long frame
 * cannot blow it up. Returns true while it is still moving.
 */
export function stepSpring(s: Spring, target: number, { omega, zeta }: SpringParams, dt: number): boolean {
  const offset = s.x - target;
  if (zeta >= 0.999) {
    // Critically damped.
    const b = s.v + omega * offset;
    const decay = Math.exp(-omega * dt);
    s.x = target + (offset + b * dt) * decay;
    s.v = (s.v - omega * b * dt) * decay;
  } else {
    const damped = omega * Math.sqrt(1 - zeta * zeta);
    const b = (s.v + zeta * omega * offset) / damped;
    const decay = Math.exp(-zeta * omega * dt);
    const cos = Math.cos(damped * dt);
    const sin = Math.sin(damped * dt);
    const x = (offset * cos + b * sin) * decay;
    s.x = target + x;
    s.v = decay * damped * (b * cos - offset * sin) - zeta * omega * x;
  }
  // Rest thresholds grow with the target, so a pixel spring does not idle on a tail nobody can see.
  const scale = Math.max(1, Math.abs(target));
  if (Math.abs(s.x - target) < 5e-4 * scale && Math.abs(s.v) < 5e-3 * scale) {
    s.x = target;
    s.v = 0;
    return false;
  }
  return true;
}

/**
 * Where a spring released at 0 with no speed is after `t` seconds, heading for 1.
 * Damping at or above 1 is drawn critically damped (heavier only arrives later).
 */
export function springAt({ omega, zeta }: SpringParams, t: number): number {
  if (zeta < 1) {
    const damped = omega * Math.sqrt(1 - zeta * zeta);
    return 1 - Math.exp(-zeta * omega * t) * (Math.cos(damped * t) + ((zeta * omega) / damped) * Math.sin(damped * t));
  }
  return 1 - Math.exp(-omega * t) * (1 + omega * t);
}

/** How long a spring from 0 takes to stay within 1/500 of 1, in seconds (0.15 to 3). */
export function springTime({ omega, zeta }: SpringParams): number {
  return Math.min(3, Math.max(0.15, Math.log(500) / (Math.min(zeta, 1) * omega)));
}

/**
 * A spring as a CSS `linear()` easing, sampled at `steps` points over
 * `springTime`. CSS then runs it without any script.
 */
export function springEasing(params: SpringParams, steps = 24): { time: number; easing: string } {
  const time = springTime(params);
  const points = Array.from({ length: steps + 1 }, (_, i) =>
    i === steps ? "1" : String(Number(springAt(params, (time * i) / steps).toFixed(3))),
  );
  return { time: Number(time.toFixed(3)), easing: `linear(${points.join(", ")})` };
}

/** A rubber band: a short pull follows almost one to one, a long one nears `limit` and never reaches it. */
export function rubberBand(offset: number, limit: number, resistance = 0.55): number {
  if (!(limit > 0)) return 0;
  return Math.sign(offset) * limit * (1 - 1 / ((Math.abs(offset) * resistance) / limit + 1));
}

/** Every spring Aura's motion uses. */
export const SPRINGS = {
  /** A press: quick, one small bounce. */
  press: { omega: 16, zeta: 0.6 },
  /**
   * Hover swell. Width and height run on different springs, so they bounce out
   * of step and the button wobbles like a drop.
   */
  hoverX: { omega: 17, zeta: 0.42 },
  hoverY: { omega: 12, zeta: 0.34 },
  /** Following a held pointer: no bounce. */
  follow: { omega: 30, zeta: 1 },
  /** Let go: back in about half a second, overshooting like gel. */
  release: { omega: 12.6, zeta: 0.58 },
  /** Something that slides under a finger. */
  drag: { omega: 40, zeta: 1 },
  /** A surface opening: lands with a small overshoot. */
  open: { omega: 22, zeta: 0.72 },
  /** A small surface popping in (selects, the mini card): a touch livelier. */
  pop: { omega: 24, zeta: 0.62 },
  /** A menu growing out of its button, along the way it opens: quick, no bounce. */
  morph: { omega: 30, zeta: 1 },
  /** The same menu across that way: slower, overshooting about 4%, so it lands like a drop. */
  morphCross: { omega: 16, zeta: 0.7 },
  /** A lens opening under a held pointer. */
  lens: { omega: 18, zeta: 0.55 },
  /** A lens closing. */
  lensClose: { omega: 22, zeta: 0.9 },
  /** The big volume number after a kick: two or three bounces you can see. */
  volumeKick: { omega: 18, zeta: 0.28 },
} as const satisfies Record<string, SpringParams>;
