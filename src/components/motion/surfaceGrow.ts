/**
 * Popovers grow out of the button that opened them. The surface starts on the
 * button's own box and opens from there: quick and without bounce along the
 * way it opens, a little looser across it, while its content clears from a
 * slight blur. Closing runs the same way back, faster.
 *
 * The morph follows the "morph" popup of Liquid Glass UI by Bilal Abdullah
 * Gürşen (MIT, https://github.com/bilalgursen/liquid-glass); here it is done
 * with CSS's own `scale` per axis, so a surface's layout and anchoring stay
 * untouched.
 *
 * Nothing here runs under the Liquid Glass theme or with motion off: the
 * caller only asks when the surface may move (see auraSurfaceMotion.ts).
 */
import { useCallback, useMemo, useRef, type ForwardedRef } from "react";

export type Box = { left: number; top: number; width: number; height: number };

export type SurfaceGrow = {
  /** `transform-origin` in the surface's own CSS px. */
  originX: number;
  originY: number;
  /** Scale per axis at which the surface covers the button. */
  sx: number;
  sy: number;
  /** The axis the surface opens along: it runs on the stiffer spring. */
  axis: "x" | "y";
};

/** A press older than this did not open the surface. */
const TRIGGER_MS = 450;
/** A button further than this from the surface's nearest edge did not open it (CSS px). */
const MAX_GAP = 120;
/** The smallest scale a surface starts from, so the maths stays sane for a tiny trigger. */
const MIN_SCALE = 0.04;
/** A pointer press on nothing button-like counts as a small box around the pointer. */
const POINTER_BOX = 24;

const TRIGGERS = 'button, [role="button"], [role="menuitem"], [role="tab"], [role="option"], [role="switch"], a[href], summary, select';

let lastTrigger: { box: Box; at: number; element: Element | null } | null = null;

function remember(box: Box, element: Element | null) {
  lastTrigger = { box: { left: box.left, top: box.top, width: box.width, height: box.height }, at: performance.now(), element };
}

function onPointerDown(event: PointerEvent) {
  const trigger = event.target instanceof Element ? event.target.closest(TRIGGERS) : null;
  if (trigger) remember(trigger.getBoundingClientRect(), trigger);
  else {
    const half = POINTER_BOX / 2;
    remember({ left: event.clientX - half, top: event.clientY - half, width: POINTER_BOX, height: POINTER_BOX }, null);
  }
}

function onClick(event: MouseEvent) {
  const trigger = event.target instanceof Element ? event.target.closest(TRIGGERS) : null;
  // A click from the keyboard has no pointer press before it.
  if (event.detail === 0 && trigger) remember(trigger.getBoundingClientRect(), trigger);
  else if (lastTrigger) lastTrigger.at = performance.now();
}

if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("click", onClick, true);
}

function gap(a: Box, b: Box): { x: number; y: number } {
  return {
    x: Math.max(0, a.left - (b.left + b.width), b.left - (a.left + a.width)),
    y: Math.max(0, a.top - (b.top + b.height), b.top - (a.top + a.height)),
  };
}

/** The point that stays put while the surface scales from `s` to 1, so that at `s` it covers `from`. */
function fixedPoint(from: number, to: number, toSize: number, s: number): number {
  return s < 1 ? (from - s * to) / (1 - s) : to + toSize / 2;
}

/**
 * Plans the grow from `trigger` into `surface` (both in viewport px, the
 * surface as drawn at full size). `layout` is where the surface's box sits
 * before its own transform; `zoom` is its CSS zoom. Null when the trigger is
 * too far away or sits inside the surface.
 */
export function planGrow(trigger: Box, surface: Box, layout: { left: number; top: number }, zoom = 1): SurfaceGrow | null {
  if (!(surface.width > 0 && surface.height > 0 && trigger.width > 0 && trigger.height > 0)) return null;
  const centreX = trigger.left + trigger.width / 2;
  const centreY = trigger.top + trigger.height / 2;
  const inside = centreX > surface.left && centreX < surface.left + surface.width
    && centreY > surface.top && centreY < surface.top + surface.height;
  const apart = gap(trigger, surface);
  if (inside || Math.hypot(apart.x, apart.y) > MAX_GAP * zoom) return null;

  const sx = Math.min(1, Math.max(MIN_SCALE, trigger.width / surface.width));
  const sy = Math.min(1, Math.max(MIN_SCALE, trigger.height / surface.height));
  const x = fixedPoint(trigger.left, surface.left, surface.width, sx);
  const y = fixedPoint(trigger.top, surface.top, surface.height, sy);
  return {
    originX: (x - layout.left) / zoom,
    originY: (y - layout.top) / zoom,
    sx,
    sy,
    // Wholly above or below the button, it opens up or down; only a menu level with it opens sideways.
    axis: apart.y === 0 && apart.x > 0 ? "x" : "y",
  };
}

type Saved = [property: string, value: string, priority: string];

function override(element: HTMLElement, values: Record<string, string>): Saved[] {
  return Object.entries(values).map(([property, value]) => {
    const saved: Saved = [property, element.style.getPropertyValue(property), element.style.getPropertyPriority(property)];
    element.style.setProperty(property, value, "important");
    return saved;
  });
}

function restore(element: HTMLElement, saved: Saved[]) {
  for (const [property, value, priority] of saved) {
    if (value) element.style.setProperty(property, value, priority);
    else element.style.removeProperty(property);
  }
}

const zoomOf = (element: HTMLElement) => (element as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom ?? 1;

/** Plans the grow for a surface that has just opened, from the last button pressed. */
function measureGrow(element: HTMLElement): SurfaceGrow | null {
  const trigger = lastTrigger;
  if (!trigger || performance.now() - trigger.at > TRIGGER_MS) return null;
  if (trigger.element && element.contains(trigger.element)) return null;

  // Measure the box as it will rest: without the surface's own scale and nudge,
  // then without its anchoring transform too, to find where its box sits.
  const loose = override(element, { scale: "none", translate: "none" });
  const surface = element.getBoundingClientRect();
  const bare = override(element, { transform: "none" });
  const layout = element.getBoundingClientRect();
  restore(element, bare);
  restore(element, loose);

  return planGrow(trigger.box, surface, layout, zoomOf(element));
}

/**
 * While the surface is scaled unevenly, its corners are scaled back so they
 * keep their shape: the surface starts as a rounded button, not a squashed one.
 */
function roundCorners(element: HTMLElement): string | null {
  const style = getComputedStyle(element);
  const corners = [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomLeftRadius, style.borderBottomRightRadius];
  const radius = corners[0];
  return /^[\d.]+px$/.test(radius) && corners.every((corner) => corner === radius) ? radius : null;
}

/**
 * Keeps the content still while the surface morphs around it: CSS scales each
 * direct child back by the surface's scale, and this puts the child's origin
 * on the surface's, so the child keeps its full size and place and the
 * surface's edge reveals it as it grows.
 */
function pinContent(element: HTMLElement, grow: SurfaceGrow) {
  const loose = override(element, { scale: "none", translate: "none" });
  const box = element.getBoundingClientRect();
  const zoom = zoomOf(element);
  const origins = [...element.children].flatMap((child) => {
    if (!(child instanceof HTMLElement)) return [];
    const rect = child.getBoundingClientRect();
    return [[child, grow.originX - (rect.left - box.left) / zoom, grow.originY - (rect.top - box.top) / zoom] as const];
  });
  restore(element, loose);
  for (const [child, x, y] of origins) child.style.setProperty("transform-origin", `${x}px ${y}px`, "important");
}

/** Lifts the clip once the surface first reaches full size on both axes. */
function unclipWhenFull(element: HTMLElement, done: () => void) {
  const full = (name: string) => Number(element.style.getPropertyValue(name) || 1) >= 0.995;
  const check = () => {
    if (!element.isConnected || !element.hasAttribute("data-surface-grow")) return;
    if (element.style.getPropertyPriority("overflow") !== "important") return;
    if (full("--surface-sx") && full("--surface-sy")) {
      element.style.removeProperty("overflow");
      done();
    } else requestAnimationFrame(check);
  };
  requestAnimationFrame(check);
}

const MORPH_RADIUS = "calc(var(--surface-radius) / var(--surface-sx, 1)) / calc(var(--surface-radius) / var(--surface-sy, 1))";

/**
 * One surface's grow: a ref for the surface, and the calls its animation makes.
 * `take` plans the grow once, on the surface's first open; later calls return
 * the same plan (not fresh), so an interrupted open resumes and closing can
 * run it back.
 */
export function useSurfaceGrow(forwarded: ForwardedRef<HTMLDivElement>) {
  const node = useRef<HTMLDivElement | null>(null);
  const plan = useRef<SurfaceGrow | null | undefined>(undefined);
  const radius = useRef<string | null>(null);
  const clipped = useRef(false);

  const ref = useCallback((element: HTMLDivElement | null) => {
    node.current = element;
    if (typeof forwarded === "function") forwarded(element);
    else if (forwarded) forwarded.current = element;
  }, [forwarded]);

  const grow = useMemo(() => ({
    element: () => node.current,
    take(allowed: boolean, opening: boolean): { grow: SurfaceGrow; fresh: boolean } | null {
      const element = node.current;
      if (!element || !allowed) return null;
      if (plan.current === undefined) {
        if (!opening) return null;
        plan.current = measureGrow(element);
        if (!plan.current) return null;
        element.style.setProperty("transform-origin", `${plan.current.originX}px ${plan.current.originY}px`, "important");
        radius.current = roundCorners(element);
        return { grow: plan.current, fresh: true };
      }
      return plan.current ? { grow: plan.current, fresh: false } : null;
    },
    /** Marks the surface as morphing: content stays put and clears from a blur, corners keep their shape. */
    begin(opening: boolean) {
      const element = node.current;
      if (!element || !plan.current) return;
      element.removeAttribute("data-surface-grow");
      pinContent(element, plan.current);
      // The pinned content is as big as the open surface, so the surface clips
      // it while it is smaller. A surface that does not clip by itself does so
      // only until it first reaches full size, so a submenu that opens beside
      // it while it is still landing is not cut off.
      const style = getComputedStyle(element);
      if (!clipped.current && style.overflowX === "visible" && style.overflowY === "visible") {
        clipped.current = true;
        element.style.setProperty("overflow", "clip", "important");
        if (opening) unclipWhenFull(element, () => { clipped.current = false; });
      }
      element.setAttribute("data-surface-grow", "");
      if (radius.current) {
        element.style.setProperty("--surface-radius", radius.current);
        element.style.setProperty("border-radius", MORPH_RADIUS, "important");
      }
    },
    /** The morph has landed: back to the surface's own corners and content. */
    settle() {
      const element = node.current;
      if (!element) return;
      element.removeAttribute("data-surface-grow");
      element.style.removeProperty("border-radius");
      if (clipped.current) element.style.removeProperty("overflow");
      clipped.current = false;
      for (const child of element.children) {
        if (child instanceof HTMLElement) child.style.removeProperty("transform-origin");
      }
    },
  }), []);

  return [ref, grow] as const;
}
