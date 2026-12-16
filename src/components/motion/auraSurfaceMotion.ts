/**
 * Aura's surfaces open on a spring: they grow from a little smaller and land
 * with a small overshoot, instead of a fixed-length fade. Upstream's poses and
 * fades stay as they are and are only extended here.
 *
 * Not under the Liquid Glass theme: there mpv draws the glass at each
 * surface's box, so the surfaces only fade (upstream's `fadeOnly`) and their
 * boxes never move or change size.
 */
import type { Transition } from "motion/react";
import { motionPresets, surfacePose, surfaceTransition, type MotionSurfaceKind } from "./motionPresets";
import { SPRINGS, springTime, type SpringParams } from "./springs";
import type { SurfaceGrow } from "./surfaceGrow";

type Sprung = { spring: SpringParams; from: number; exitTo: number };

/** Each kind's spring, the scale it opens from, and the scale it leaves toward. Backdrops only fade. */
const SPRUNG: Partial<Record<MotionSurfaceKind, Sprung>> = {
  popover: { spring: SPRINGS.pop, from: 0.94, exitTo: 0.97 },
  panel: { spring: SPRINGS.open, from: 0.97, exitTo: 0.985 },
  dialog: { spring: SPRINGS.open, from: 0.96, exitTo: 0.98 },
  settingsDialog: { spring: SPRINGS.open, from: 0.97, exitTo: 0.985 },
  sidebar: { spring: SPRINGS.open, from: 1, exitTo: 1 },
};

function sprung(kind: MotionSurfaceKind, allowed: boolean, fadeOnly: boolean): Sprung | undefined {
  return allowed && !fadeOnly ? SPRUNG[kind] : undefined;
}

/** Upstream's pose, plus the scale the spring moves. */
export function auraSurfacePose(
  kind: MotionSurfaceKind,
  phase: "initial" | "visible" | "exit",
  allowed: boolean,
  fadeOnly = false,
) {
  const pose = surfacePose(kind, phase, allowed, fadeOnly);
  const motion = sprung(kind, allowed, fadeOnly);
  if (!motion || motion.from === 1) return pose;
  const scale = phase === "visible" ? 1 : phase === "initial" ? motion.from : motion.exitTo;
  // Motion owns the dialog's transform already (`y`); the others move through
  // CSS's own `translate` and `scale`, which compose with their anchoring.
  // A number, not a string: Motion only eases a unitless custom property given as one.
  return kind === "dialog" ? { ...pose, scale } : { ...pose, "--surface-scale": scale };
}

const motionSpring = ({ omega, zeta }: SpringParams) => ({
  type: "spring" as const,
  stiffness: omega * omega,
  damping: 2 * zeta * omega,
  mass: 1,
  restDelta: 0.0005,
});

/**
 * Opening runs on the spring; opacity and colour keep upstream's fade, so
 * nothing ever shows more than fully. Closing keeps upstream's quick ease-in.
 */
export function auraSurfaceTransition(
  kind: MotionSurfaceKind,
  phase: "enter" | "exit",
  motionAllowed: boolean,
  fadeOnly = false,
): Transition {
  const fade = surfaceTransition(kind, phase, motionAllowed);
  const motion = sprung(kind, motionAllowed, fadeOnly);
  if (!motion || phase === "exit") return fade;
  return {
    ...motionSpring(motion.spring),
    opacity: fade,
    backgroundColor: fade,
  };
}

/** Only popovers grow out of their button, and only where surfaces may move at all. */
export function auraMayGrow(kind: MotionSurfaceKind, allowed: boolean, fadeOnly = false): boolean {
  return kind === "popover" && sprung(kind, allowed, fadeOnly) !== undefined;
}

/**
 * A popover growing out of its button (surfaceGrow.ts): it starts on the
 * button's box and leaves back toward it. Scale runs per axis; the content's
 * opacity and blur follow `--surface-content`.
 */
export function auraGrowPose(phase: "initial" | "visible" | "exit", grow: SurfaceGrow) {
  const open = phase === "visible";
  return {
    opacity: open ? 1 : 0,
    "--surface-y": "0px",
    "--surface-scale": 1,
    "--surface-sx": open ? 1 : grow.sx,
    "--surface-sy": open ? 1 : grow.sy,
    "--surface-content": open ? 1 : 0,
  };
}

/** Closing a grown popover takes this long, in seconds. */
const GROW_EXIT = 0.18;

/** Opening: the way it opens on `morph`, across on `morphCross`. Closing: the same way back, quicker. */
export function auraGrowTransition(phase: "enter" | "exit", grow: SurfaceGrow): Transition {
  if (phase === "exit") {
    const ease = [0.3, 0, 0.8, 0.15] as const;
    return {
      default: { type: "tween", duration: GROW_EXIT, ease },
      opacity: { type: "tween", duration: motionPresets.popover.exit, ease },
      "--surface-content": { type: "tween", duration: 0.08, ease },
    };
  }
  const along = motionSpring(SPRINGS.morph);
  const across = motionSpring(SPRINGS.morphCross);
  const ease = [0.05, 0.7, 0.1, 1] as const;
  return {
    default: { type: "tween", duration: 0 },
    "--surface-sx": grow.axis === "x" ? along : across,
    "--surface-sy": grow.axis === "y" ? along : across,
    opacity: { type: "tween", duration: 0.12, ease },
    "--surface-content": { type: "tween", duration: 0.2, delay: 0.05, ease },
  };
}

/** How long a grow takes, in seconds. */
export function auraGrowSeconds(phase: "enter" | "exit"): number {
  return phase === "enter" ? Math.max(springTime(SPRINGS.morph), springTime(SPRINGS.morphCross)) : GROW_EXIT;
}

/** How long the move takes, in seconds. */
export function auraSurfaceSeconds(kind: MotionSurfaceKind, phase: "enter" | "exit", allowed: boolean, fadeOnly = false): number {
  const motion = sprung(kind, allowed, fadeOnly);
  return motion && phase === "enter" ? springTime(motion.spring) : motionPresets[kind][phase];
}
