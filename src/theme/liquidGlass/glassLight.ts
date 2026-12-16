/**
 * The light Aura's Liquid Glass catches from the pointer. mpv's glass shader
 * (floating_glass.glsl) leans its key light toward the pointer, slides a glint
 * along the rim under it, and glows where a press lands. This module tracks the
 * pointer and eases two values for it: how present it is (fading in and out
 * as it enters and leaves the window) and how pressed it is (rising fast,
 * fading slower, like light let in and let go).
 *
 * The idea and the numbers follow Liquid Glass UI by Bilal Abdullah Gürşen
 * (MIT, https://github.com/bilalgursen/liquid-glass).
 */

/** The pointer's light, in fractions of the viewport. `a`: presence, `p`: press, both 0..1. */
export type GlassLight = { x: number; y: number; a: number; p: number };

/** A glass surface as LiquidGlassSync sends it: fractions of the viewport, and its opacity. */
export type GlassBox = { x: number; y: number; w: number; h: number; a: number };

/** Past this many CSS px from every surface the light does nothing; the shader fades it out by then too. */
export const LIGHT_REACH_PX = 240;

/** Per second: how fast presence and press move toward where they are going. */
const RATE = { appear: 14, leave: 6, press: 28, release: 5 };

let x = 0;
let y = 0;
let inside = false;
let pressed = false;
let presence = 0;
let press = 0;
let raf = 0;
let lastFrame = 0;
let users = 0;
const listeners = new Set<() => void>();

function approach(value: number, target: number, rate: number, dt: number): number {
  const next = target + (value - target) * Math.exp(-rate * dt);
  return Math.abs(next - target) < 0.004 ? target : next;
}

function frame(now: number) {
  raf = 0;
  const dt = lastFrame ? Math.min(0.05, (now - lastFrame) / 1000) : 1 / 60;
  lastFrame = now;
  presence = approach(presence, inside ? 1 : 0, inside ? RATE.appear : RATE.leave, dt);
  press = approach(press, pressed ? 1 : 0, pressed ? RATE.press : RATE.release, dt);
  listeners.forEach((listener) => listener());
  if (presence !== (inside ? 1 : 0) || press !== (pressed ? 1 : 0)) raf = requestAnimationFrame(frame);
  else lastFrame = 0;
}

function kick() {
  if (!raf) raf = requestAnimationFrame(frame);
}

function onMove(event: PointerEvent) {
  x = event.clientX;
  y = event.clientY;
  inside = true;
  kick();
}

function onDown(event: PointerEvent) {
  onMove(event);
  if (event.button === 0) pressed = true;
}

function onUp() {
  pressed = false;
  kick();
}

function onLeave() {
  inside = false;
  pressed = false;
  kick();
}

/** Starts tracking the pointer; the returned call stops it once nobody else needs it. */
export function startGlassLight(): () => void {
  users += 1;
  if (users === 1) {
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerdown", onDown, { capture: true, passive: true });
    window.addEventListener("pointerup", onUp, { capture: true, passive: true });
    window.addEventListener("pointercancel", onUp, { capture: true, passive: true });
    document.documentElement.addEventListener("pointerleave", onLeave);
    window.addEventListener("blur", onLeave);
  }
  return () => {
    users -= 1;
    if (users > 0) return;
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerdown", onDown, { capture: true });
    window.removeEventListener("pointerup", onUp, { capture: true });
    window.removeEventListener("pointercancel", onUp, { capture: true });
    document.documentElement.removeEventListener("pointerleave", onLeave);
    window.removeEventListener("blur", onLeave);
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    lastFrame = 0;
    inside = false;
    pressed = false;
    presence = 0;
    press = 0;
  };
}

/** Calls `listener` once per frame while the light moves or changes. */
export function subscribeGlassLight(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * The light to send with `surfaces`, or null when it would show nowhere: the
 * pointer is away, or farther than LIGHT_REACH_PX from every visible surface.
 * Null keeps the payload unchanged while the pointer roams the picture, so
 * nothing is sent to mpv for it. Values are rounded so tiny changes send nothing.
 */
export function lightNear(
  pointer: { x: number; y: number; a: number; p: number },
  surfaces: readonly GlassBox[],
  viewportW: number,
  viewportH: number,
): GlassLight | null {
  const a = Math.round(pointer.a * 100) / 100;
  if (a <= 0 || viewportW <= 0 || viewportH <= 0) return null;
  const near = surfaces.some((s) => {
    if (!(s.a > 0.005 && s.w > 0 && s.h > 0)) return false;
    const dx = Math.max(0, s.x * viewportW - pointer.x, pointer.x - (s.x + s.w) * viewportW);
    const dy = Math.max(0, s.y * viewportH - pointer.y, pointer.y - (s.y + s.h) * viewportH);
    return Math.hypot(dx, dy) < LIGHT_REACH_PX;
  });
  if (!near) return null;
  return {
    x: Math.round((pointer.x / viewportW) * 1e5) / 1e5,
    y: Math.round((pointer.y / viewportH) * 1e5) / 1e5,
    a,
    p: Math.round(pointer.p * 100) / 100,
  };
}

/** The current light for `surfaces` (see lightNear). */
export function glassLightFor(surfaces: readonly GlassBox[], viewportW: number, viewportH: number): GlassLight | null {
  return lightNear({ x, y, a: presence, p: press }, surfaces, viewportW, viewportH);
}
