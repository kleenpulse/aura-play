/**
 * Keeps a scrolling page's position per place and puts it back on return.
 * The rules are in utils/scrollMemory.ts; this binds them to an element.
 */
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { createScrollMemory, markOf, putBack, type ScrollMemory } from "../utils/scrollMemory";

/** Putting a mark back is done after this many frames in a row with nothing left to move. */
const CALM_FRAMES = 2;
/** A page whose content never arrives is given up on after about a second and a half. */
const MAX_FRAMES = 90;
/** The viewer taking the page in hand ends the putting back at once. */
const TAKEOVER = ["wheel", "pointerdown", "keydown", "touchstart"] as const;

export interface ScrollVisit {
  /** What the scroller shows now. */
  place: string;
  /** Goes up each time the viewer arrives somewhere, the same place included. */
  count: number;
  /** Whether that arrival came back to the place (back, forward, up) and was not a fresh opening. */
  returning: boolean;
  /** False while the place's content is still being read. */
  ready: boolean;
}

export function useScrollMemory(scroller: RefObject<HTMLElement | null>, { place, count, returning, ready }: ScrollVisit): void {
  const store = useRef<ScrollMemory | null>(null);
  store.current ??= createScrollMemory();
  const memory = store.current;
  const seen = useRef(-1);

  // First, so the mark waits before any scroll event the new content causes.
  useLayoutEffect(() => {
    // `returning` speaks of an arrival; a place that changed without one (another tab) is new.
    memory.arrive(place, returning && count !== seen.current);
    seen.current = count;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memory, place, count]);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    if (!ready) {
      memory.hold();
      return;
    }
    const mark = memory.waiting();
    if (!mark) return;
    let frame = 0;
    let frames = 0;
    let calm = 0;
    const release = () => {
      cancelAnimationFrame(frame);
      for (const type of TAKEOVER) element.removeEventListener(type, finish);
    };
    const finish = () => {
      release();
      memory.settle();
    };
    const step = () => {
      calm = putBack(element, mark) ? calm + 1 : 0;
      if (calm >= CALM_FRAMES || ++frames >= MAX_FRAMES) finish();
      else frame = requestAnimationFrame(step);
    };
    for (const type of TAKEOVER) element.addEventListener(type, finish, { passive: true });
    step();
    // The mark stays waiting: whatever runs next (a new place, the content arriving) decides.
    return release;
  }, [scroller, memory, place, count, ready]);

  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    let frame = 0;
    const onScroll = () => {
      if (frame || memory.waiting()) return;
      const at = memory.place();
      frame = requestAnimationFrame(() => {
        frame = 0;
        memory.note(at, () => markOf(element));
      });
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      element.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, [scroller, memory]);
}
