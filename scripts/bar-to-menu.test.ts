import { beforeEach, describe, expect, test } from "bun:test";
import {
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

function stubStorage() {
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
  };
}

describe("bar buttons moved to the right-click menu", () => {
  beforeEach(stubStorage);

  test("pin and screenshot are the moved bar buttons", () => {
    expect(isMovedBarButton("alwaysOnTop")).toBe(true);
    expect(isMovedBarButton("screenshot")).toBe(true);
    expect(isMovedBarButton("playlist")).toBe(false);
    expect(isMovedBarButton("fullscreen")).toBe(false);
  });

  test("the bar's record keeps every other button as it was", () => {
    const before = { alwaysOnTop: true, screenshot: true, playlist: true, info: false };
    expect(withoutMovedButtons(before)).toEqual({
      alwaysOnTop: false,
      screenshot: false,
      playlist: true,
      info: false,
    });
    expect(before.alwaysOnTop).toBe(true);
  });

  test("every moved entry is a real menu entry", () => {
    const known = MENU_ITEM_REGISTRY.map((entry) => entry.id);
    for (const id of MOVED_MENU_ITEMS) expect(known).toContain(id);
  });

  test("missing entries go in after the last one already there", () => {
    const layout = [item("open_file"), divider, item("screenshot"), item("chapters"), divider, item("settings")];
    expect(ids(addMovedItems(layout))).toEqual([
      "open_file", "|", "screenshot", "ghosts", "always_on_top", "chapters", "|", "settings",
    ]);
  });

  test("a menu with none of them gets a group at the end", () => {
    const layout = [item("open_file"), divider, item("settings")];
    expect(ids(addMovedItems(layout))).toEqual([
      "open_file", "|", "settings", "|", "screenshot", "ghosts", "always_on_top",
    ]);
  });

  test("a menu that has them all is left alone", () => {
    const layout = [item("always_on_top"), item("ghosts"), item("screenshot")];
    expect(addMovedItems(layout)).toBe(layout);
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
