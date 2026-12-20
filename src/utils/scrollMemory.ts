/**
 * Where a scrolling page was left, kept per place for the session, so coming
 * back to a place (back, forward, up) finds it where it was. A place opened
 * afresh starts at its top, as in any file browser.
 *
 * A pixel offset alone is not enough for the library: tiles off screen are not
 * rendered and take an estimated height, so the same number of pixels is a
 * different row before and after. A mark therefore also names the first tile
 * on screen and how far from the top edge it sat, and that is what is put back.
 */

export interface ScrollMark {
  /** The scroll offset in pixels: all there is to go by on a page without tiles. */
  top: number;
  /** Which tile was first on screen, counted among the page's tiles in order; null when none was found. */
  tile: number | null;
  /** How far that tile's top edge sat below the scroller's (negative when cut off above). */
  offset: number;
}

export const TOP: ScrollMark = { top: 0, tile: null, offset: 0 };

const TILE = "[data-tile-index]";
/** Where a tile is looked for: down the left column and the middle, this far below the top edge. */
const PROBE_DEPTH = 330;
const PROBE_STEP = 36;
const PROBE_ACROSS = [0.12, 0.5];

/** Where the scroller is now. */
export function markOf(scroller: HTMLElement): ScrollMark {
  const top = scroller.scrollTop;
  if (top <= 0) return TOP;
  const box = scroller.getBoundingClientRect();
  const depth = Math.min(box.height, PROBE_DEPTH);
  for (let down = 6; down < depth; down += PROBE_STEP) {
    for (const across of PROBE_ACROSS) {
      const hit = scroller.ownerDocument.elementFromPoint(box.left + box.width * across, box.top + down)?.closest<HTMLElement>(TILE);
      // Anything over the page (a menu, the search) is not the page.
      if (!hit || !scroller.contains(hit)) continue;
      const tile = Array.prototype.indexOf.call(scroller.querySelectorAll(TILE), hit) as number;
      return { top, tile, offset: hit.getBoundingClientRect().top - box.top };
    }
  }
  return { top, tile: null, offset: 0 };
}

/**
 * Moves the scroller toward a mark. True when it is there. False when it is
 * not yet, because the page's content has not arrived or only now took its
 * real size, and the caller should try again on a later frame.
 */
export function putBack(scroller: HTMLElement, mark: ScrollMark): boolean {
  const tile = mark.tile === null ? undefined : scroller.querySelectorAll<HTMLElement>(TILE)[mark.tile];
  if (!tile) {
    if (Math.abs(scroller.scrollTop - mark.top) >= 1) scroller.scrollTop = mark.top;
    return Math.abs(scroller.scrollTop - mark.top) < 1;
  }
  const gap = tile.getBoundingClientRect().top - scroller.getBoundingClientRect().top - mark.offset;
  if (Math.abs(gap) < 1) return true;
  const before = scroller.scrollTop;
  scroller.scrollTop = before + gap;
  // At the end of the page the tile can go no higher: that is as close as it gets.
  return Math.abs(scroller.scrollTop - before) < 1;
}

export interface ScrollMemory {
  /**
   * Arriving at a place. Come back to (`returning`), its mark waits to be put
   * back. Opened afresh, the top does, and what was kept of it is forgotten.
   */
  arrive: (place: string, returning: boolean) => void;
  /** The place's content is being read again: what was on screen should come back after. */
  hold: () => void;
  /** The mark that waits to be put back, if any. */
  waiting: () => ScrollMark | null;
  /** The waiting mark was put back, or the viewer took over. */
  settle: () => void;
  /** The place the viewer is at. */
  place: () => string;
  /**
   * Notes where `place` is now. Refused while a mark waits (those scrolls are
   * the page settling, not the viewer) and for a place already left.
   */
  note: (place: string, mark: () => ScrollMark) => boolean;
}

export function createScrollMemory(): ScrollMemory {
  const marks = new Map<string, ScrollMark>();
  let here = "";
  let waiting: ScrollMark | null = null;
  return {
    arrive(place, returning) {
      here = place;
      if (!returning) marks.delete(place);
      waiting = marks.get(place) ?? TOP;
    },
    hold() {
      if (!waiting) waiting = marks.get(here) ?? null;
    },
    waiting: () => waiting,
    settle() {
      waiting = null;
    },
    place: () => here,
    note(place, mark) {
      if (waiting || place !== here) return false;
      marks.set(place, mark());
      return true;
    },
  };
}
