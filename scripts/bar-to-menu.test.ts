import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  BAR_MOVES,
  MOVED_MENU_ITEMS,
  addMovedItems,
  isMovedBarButton,
  moveBarItemsIn,
  noteBarItemsMoved,
  withoutMovedButtons,
} from "../src/utils/barToMenu";
import {
  canOpenGhostsPanel,
  isGhostsPanelOpen,
  mountGhostsPanelHost,
  openGhostsPanel,
  setGhostsPanelOpen,
} from "../src/utils/ghostsPanel";
import type { LayoutEntry } from "../src/utils/contextMenuLayout";
import { MENU_ITEM_REGISTRY } from "../src/utils/contextMenuRegistry";

const item = (id: string) => ({ type: "item", id }) as LayoutEntry;
const divider: LayoutEntry = { type: "divider" };
const ids = (layout: LayoutEntry[]) => layout.map((entry) => (entry.type === "item" ? entry.id : "|"));
const [firstMove, mediaInfoMove] = BAR_MOVES;

function stubStorage() {
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
  };
}

describe("bar buttons moved to the right-click menu", () => {
  beforeEach(stubStorage);

  test("pin, screenshot and MediaInfo are the moved bar buttons", () => {
    expect(isMovedBarButton("alwaysOnTop")).toBe(true);
    expect(isMovedBarButton("screenshot")).toBe(true);
    expect(isMovedBarButton("mediaInfo")).toBe(true);
    // The small stats overlay keeps its button.
    expect(isMovedBarButton("info")).toBe(false);
    expect(isMovedBarButton("playlist")).toBe(false);
    expect(isMovedBarButton("fullscreen")).toBe(false);
  });

  test("the bar's record keeps every other button as it was", () => {
    const before = { alwaysOnTop: true, screenshot: true, mediaInfo: true, playlist: true, info: false };
    expect(withoutMovedButtons(before)).toEqual({
      alwaysOnTop: false,
      screenshot: false,
      mediaInfo: false,
      playlist: true,
      info: false,
    });
    expect(before.alwaysOnTop).toBe(true);
  });

  test("every moved entry is a real menu entry", () => {
    const known = MENU_ITEM_REGISTRY.map((entry) => entry.id);
    for (const id of MOVED_MENU_ITEMS) expect(known).toContain(id);
    expect(MOVED_MENU_ITEMS).toContain("detailed_media_info");
  });

  test("each move has a key of its own", () => {
    expect(new Set(BAR_MOVES.map((move) => move.key)).size).toBe(BAR_MOVES.length);
  });

  test("missing entries go in after the last one already there", () => {
    const layout = [item("open_file"), divider, item("screenshot"), item("chapters"), divider, item("settings")];
    expect(ids(addMovedItems(layout, firstMove.items))).toEqual([
      "open_file", "|", "screenshot", "ghosts", "always_on_top", "chapters", "|", "settings",
    ]);
  });

  test("a menu with none of them gets a group at the end", () => {
    const layout = [item("open_file"), divider, item("settings")];
    expect(ids(addMovedItems(layout, firstMove.items))).toEqual([
      "open_file", "|", "settings", "|", "screenshot", "ghosts", "always_on_top",
    ]);
  });

  test("a menu that has them all is left alone", () => {
    const layout = [item("always_on_top"), item("ghosts"), item("screenshot"), item("detailed_media_info")];
    expect(addMovedItems(layout)).toBe(layout);
    expect(moveBarItemsIn(layout)).toBe(layout);
  });

  test("a saved menu is given the entries until the move is noted", () => {
    const layout = [item("open_file"), item("settings")];
    expect(ids(moveBarItemsIn(layout))).toContain("ghosts");
    // The save failed, so nothing was noted: the next start offers them again.
    expect(ids(moveBarItemsIn(layout))).toContain("ghosts");
    noteBarItemsMoved();
    // Saved. The viewer removed them again: they stay removed.
    expect(moveBarItemsIn(layout)).toBe(layout);
  });

  test("a menu that had the first move still gets MediaInfo, once", () => {
    localStorage.setItem(firstMove.key, "1");
    // Arranged by hand, with MediaInfo taken out while its button was still on the bar.
    const layout = [item("open_file"), divider, item("screenshot"), item("settings")];
    expect(ids(moveBarItemsIn(layout))).toEqual([
      "open_file", "|", "screenshot", "settings", "|", "detailed_media_info",
    ]);
    noteBarItemsMoved();
    expect(localStorage.getItem(mediaInfoMove.key)).toBe("1");
    expect(moveBarItemsIn(layout)).toBe(layout);
  });

  test("a menu that kept its MediaInfo entry is left alone by that move", () => {
    localStorage.setItem(firstMove.key, "1");
    const layout = [item("open_file"), item("detailed_media_info"), item("settings")];
    expect(moveBarItemsIn(layout)).toBe(layout);
  });

  test("a new menu has MediaInfo without any move", () => {
    // Read as text: loading the layout module would start its read of the saved menu.
    const source = readFileSync(join(import.meta.dir, "../src/utils/contextMenuLayout.ts"), "utf8");
    const defaults = source.slice(source.indexOf("export const DEFAULT_LAYOUT"), source.indexOf("];", source.indexOf("export const DEFAULT_LAYOUT")));
    expect(defaults).toContain('id: "detailed_media_info"');
  });

  test("a new menu, built from the defaults, is never changed later", () => {
    noteBarItemsMoved();
    const layout = [item("open_file")];
    expect(moveBarItemsIn(layout)).toBe(layout);
  });

  test("the Ghosts panel opens only while a control bar is there to hold it", () => {
    expect(canOpenGhostsPanel()).toBe(false);
    openGhostsPanel();
    expect(isGhostsPanelOpen()).toBe(false);

    const leave = mountGhostsPanelHost();
    expect(canOpenGhostsPanel()).toBe(true);
    openGhostsPanel();
    expect(isGhostsPanelOpen()).toBe(true);
    setGhostsPanelOpen(false);
    expect(isGhostsPanelOpen()).toBe(false);

    // The bar goes (mini player, float) with the panel open: it must not come back by itself.
    openGhostsPanel();
    leave();
    expect(isGhostsPanelOpen()).toBe(false);
    expect(canOpenGhostsPanel()).toBe(false);
  });
});
