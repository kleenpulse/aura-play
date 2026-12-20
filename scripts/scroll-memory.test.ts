// The library's scroll memory: what a mark holds, how it is put back when the
// page's rows have another height than when it was taken, and when the memory
// listens. Also the tile's paint clip, which must clear its roundest corner.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TOP, createScrollMemory, markOf, putBack, type ScrollMark } from "../src/utils/scrollMemory";

/**
 * A page of tiles in rows of four, as the scroller sees it. `rowHeight` can be
 * changed after a mark is taken: off-screen tiles take an estimated height, so
 * a page reopened is not laid out as it was left.
 */
function page(options: { tiles: number; rowHeight: number; header?: number; viewport?: number }) {
  const header = options.header ?? 60;
  const viewport = options.viewport ?? 600;
  const EDGE = 100;
  const state = { rowHeight: options.rowHeight, tiles: options.tiles, top: 0, covered: false };
  const height = () => header + Math.ceil(state.tiles / 4) * state.rowHeight;
  const clamp = (value: number) => Math.max(0, Math.min(value, Math.max(0, height() - viewport)));
  // One object per tile for the page's life, as in a document.
  const made = new Map<number, object>();
  const tileAt = (index: number) => {
    let tile = made.get(index);
    if (!tile) {
      const own = {
        index,
        getBoundingClientRect: () => ({ top: EDGE + header + Math.floor(index / 4) * state.rowHeight - state.top }),
        closest: () => own,
      };
      made.set(index, (tile = own));
    }
    return tile;
  };
  const tiles = () => Array.from({ length: state.tiles }, (_, index) => tileAt(index));
  const scroller = {
    get scrollTop() {
      return state.top;
    },
    set scrollTop(value: number) {
      state.top = clamp(value);
    },
    getBoundingClientRect: () => ({ top: EDGE, left: 0, width: 1000, height: viewport }),
    querySelectorAll: () => tiles(),
    contains: (node: unknown) => typeof node === "object" && node !== null && "index" in node,
    ownerDocument: {
      elementFromPoint: (x: number, y: number) => {
        if (state.covered) return { closest: () => ({ overlay: true }) };
        const inPage = y - EDGE + state.top - header;
        if (inPage < 0) return { closest: () => null };
        const row = Math.floor(inPage / state.rowHeight);
        // The last 24px of a row are the gap between rows.
        if (inPage - row * state.rowHeight > state.rowHeight - 24) return { closest: () => null };
        const index = row * 4 + Math.min(3, Math.floor(x / 250));
        return index < state.tiles ? tileAt(index) : { closest: () => null };
      },
    },
  };
  return { state, scroller: scroller as unknown as HTMLElement };
}

const settle = (scroller: HTMLElement, mark: ScrollMark, frames = 6) => {
  let calm = 0;
  for (let frame = 0; frame < frames && calm < 2; frame++) calm = putBack(scroller, mark) ? calm + 1 : 0;
  return calm >= 2;
};

describe("a mark", () => {
  test("at the top of a page is the top", () => {
    const { scroller } = page({ tiles: 40, rowHeight: 216 });
    expect(markOf(scroller)).toEqual(TOP);
  });

  test("names the first tile on screen and how far above the edge it starts", () => {
    const { scroller, state } = page({ tiles: 80, rowHeight: 216 });
    state.top = 1000;
    const mark = markOf(scroller);
    // Row 4 starts at 60 + 4 * 216 = 924, so it is cut off 76px above the edge.
    expect(mark).toEqual({ top: 1000, tile: 16, offset: -76 });
  });

  test("looks further down when the top edge falls in the gap between rows", () => {
    const { scroller, state } = page({ tiles: 80, rowHeight: 216 });
    // 6px below the edge is in the last 24px of row 3.
    state.top = 60 + 4 * 216 - 20;
    const mark = markOf(scroller);
    expect(mark.tile).toBe(16);
    expect(mark.offset).toBe(20);
  });

  test("falls back to pixels on a page without tiles, or when something covers the page", () => {
    const empty = page({ tiles: 0, rowHeight: 216, header: 3000 });
    empty.state.top = 700;
    expect(markOf(empty.scroller)).toEqual({ top: 700, tile: null, offset: 0 });

    const covered = page({ tiles: 80, rowHeight: 216 });
    covered.state.top = 1000;
    covered.state.covered = true;
    expect(markOf(covered.scroller)).toEqual({ top: 1000, tile: null, offset: 0 });
  });
});

describe("putting a mark back", () => {
  test("lands on the same tile when the rows have another height than before", () => {
    const { scroller, state } = page({ tiles: 400, rowHeight: 216 });
    state.top = 9000;
    const mark = markOf(scroller);
    const row = Math.floor(mark.tile! / 4);

    // Reopened: rows not yet on screen take the estimate.
    state.top = 0;
    state.rowHeight = 224;
    expect(settle(scroller, mark)).toBe(true);
    expect(state.top).toBe(60 + row * 224 - mark.offset);
    // The pixels alone would have shown another row.
    expect(Math.floor((9000 - 60) / 224)).not.toBe(row);
    expect(markOf(scroller)).toMatchObject({ tile: mark.tile, offset: mark.offset });
  });

  test("follows the tile when its row takes its real size a frame later", () => {
    const { scroller, state } = page({ tiles: 200, rowHeight: 224 });
    const mark: ScrollMark = { top: 3000, tile: 52, offset: -40 };
    expect(putBack(scroller, mark)).toBe(false);
    state.rowHeight = 216;
    expect(putBack(scroller, mark)).toBe(false);
    expect(putBack(scroller, mark)).toBe(true);
    expect(state.top).toBe(60 + 13 * 216 + 40);
  });

  test("waits while the page's content has not arrived, then lands", () => {
    const { scroller, state } = page({ tiles: 0, rowHeight: 216 });
    const mark: ScrollMark = { top: 2000, tile: 36, offset: -10 };
    expect(putBack(scroller, mark)).toBe(false);
    expect(putBack(scroller, mark)).toBe(false);
    expect(state.top).toBe(0);

    state.tiles = 120;
    expect(settle(scroller, mark)).toBe(true);
    expect(state.top).toBe(60 + 9 * 216 + 10);
  });

  test("goes as far as the page allows when it got shorter", () => {
    const { scroller, state } = page({ tiles: 200, rowHeight: 216 });
    const mark: ScrollMark = { top: 9000, tile: 196, offset: -500 };
    state.tiles = 200;
    expect(settle(scroller, mark)).toBe(true);
    expect(state.top).toBe(60 + 50 * 216 - 600);
  });

  test("the top is put back at once, and a pixel mark is set once", () => {
    const { scroller, state } = page({ tiles: 200, rowHeight: 216 });
    state.top = 4000;
    expect(putBack(scroller, TOP)).toBe(true);
    expect(state.top).toBe(0);
    expect(putBack(scroller, { top: 1500, tile: null, offset: 0 })).toBe(true);
    expect(state.top).toBe(1500);
  });
});

describe("the memory", () => {
  const at = (top: number): ScrollMark => ({ top, tile: 8, offset: -top });
  /** Arrives, lets the page settle, and scrolls to `top`. */
  const visit = (memory: ReturnType<typeof createScrollMemory>, place: string, returning: boolean, top?: number) => {
    memory.arrive(place, returning);
    const waited = memory.waiting();
    memory.settle();
    if (top !== undefined) memory.note(place, () => at(top));
    return waited;
  };

  test("a place never seen opens at the top, however it is reached", () => {
    const memory = createScrollMemory();
    expect(visit(memory, "videos", false)).toEqual(TOP);
    expect(visit(memory, "music", true)).toEqual(TOP);
  });

  test("coming back to a place finds it where it was left", () => {
    const memory = createScrollMemory();
    visit(memory, "videos", false, 900);
    visit(memory, "videos/a film", false, 300);
    // Back, then forward.
    expect(visit(memory, "videos", true)).toEqual(at(900));
    expect(visit(memory, "videos/a film", true)).toEqual(at(300));
  });

  test("a place opened afresh starts at the top, and what was kept of it is forgotten", () => {
    const memory = createScrollMemory();
    visit(memory, "videos", false, 900);
    visit(memory, "videos/a film", false, 300);
    visit(memory, "videos", true);
    // The folder is clicked again, not gone forward to.
    expect(visit(memory, "videos/a film", false)).toEqual(TOP);
    // Left at its top without a scroll, then come back to: still the top, not the old 300.
    visit(memory, "videos", true);
    expect(visit(memory, "videos/a film", true)).toEqual(TOP);
  });

  test("the place the viewer is at, opened again, goes to its top", () => {
    const memory = createScrollMemory();
    visit(memory, "videos", false, 900);
    expect(visit(memory, "videos", false)).toEqual(TOP);
  });

  test("scrolls made while a mark waits are the page settling, not the viewer", () => {
    const memory = createScrollMemory();
    visit(memory, "videos", false, 900);
    visit(memory, "home", false);
    memory.arrive("videos", true);
    // The new content is shorter for a moment and the browser moves the page to its top.
    expect(memory.note("videos", () => at(0))).toBe(false);
    expect(memory.waiting()).toEqual(at(900));
  });

  test("a scroll reported late, for a place already left, is dropped", () => {
    const memory = createScrollMemory();
    visit(memory, "videos", false);
    visit(memory, "home", false);
    expect(memory.note("videos", () => at(700))).toBe(false);
    expect(visit(memory, "videos", true)).toEqual(TOP);
  });

  test("a refused note does not measure the page", () => {
    const memory = createScrollMemory();
    memory.arrive("videos", false);
    let measured = 0;
    memory.note("videos", () => (measured++, at(1)));
    expect(measured).toBe(0);
  });

  test("a place read again keeps what was on screen", () => {
    const memory = createScrollMemory();
    visit(memory, "videos", false, 900);
    memory.hold();
    expect(memory.waiting()).toEqual(at(900));
    // Holding twice, or a scroll while the mark waits, changes nothing.
    memory.note("videos", () => at(0));
    memory.hold();
    expect(memory.waiting()).toEqual(at(900));
  });

  test("a place at its top has nothing to hold", () => {
    const memory = createScrollMemory();
    visit(memory, "videos", false);
    memory.hold();
    expect(memory.waiting()).toBeNull();
  });
});

describe("the tile's paint clip", () => {
  test("reaches past the roundest corner the settings allow", () => {
    const root = join(import.meta.dir, "..", "src");
    const css = readFileSync(join(root, "styles", "explorer", "explorer.css"), "utf8");
    const tile = css.slice(css.indexOf("\n.explorer-tile {"), css.indexOf("\n.explorer-tile:focus-visible"));
    expect(tile).toContain("content-visibility: auto");
    const margin = Number(/overflow-clip-margin:\s*(\d+)px;/.exec(tile)?.[1]);
    expect(margin).toBeGreaterThan(0);

    // The largest tile corner: the roundness setting's ceiling times the "lg" factor.
    const tokens = readFileSync(join(root, "theme", "tokens.ts"), "utf8");
    const ceiling = Number(/Math\.min\((\d+), Math\.round\(controlsRadius\)\)/.exec(tokens)?.[1]);
    const factor = Number(/lg: `\$\{Math\.max\(\d+, Math\.round\(r \* ([\d.]+)\)\)\}px`/.exec(tokens)?.[1]);
    expect(ceiling).toBeGreaterThan(0);
    expect(factor).toBeGreaterThan(0);
    const corner = Math.round(ceiling * factor);
    // A point in the very corner of a box of radius r is (√2 − 1) r outside the curve.
    expect(margin).toBeGreaterThanOrEqual(Math.ceil(corner * (Math.SQRT2 - 1)));
  });
});
