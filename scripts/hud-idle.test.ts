import { describe, expect, test } from "bun:test";
import { HUD_MENUS, HUD_PANELS, settleHudForIdle } from "../src/utils/hudIdle";

/** A stub document: which selectors match, and what got dispatched where. */
function stubDocument(open: string[]) {
  const dispatched: Array<{ type: string; bubbles: boolean; button: number }> = [];
  const listeners = new Map<string, number>();
  class Pointer {
    constructor(public type: string, public init: { bubbles: boolean; button: number }) {}
  }
  const html = {
    dispatchEvent(event: Pointer) {
      dispatched.push({ type: event.type, bubbles: event.init.bubbles, button: event.init.button });
      return true;
    },
  };
  const root = {
    defaultView: { PointerEvent: Pointer, MouseEvent: Pointer },
    documentElement: html,
    querySelector: (selector: string) => (open.some((name) => selector.split(", ").includes(name)) ? {} : null),
    addEventListener: (type: string) => listeners.set(type, (listeners.get(type) ?? 0) + 1),
    removeEventListener: (type: string) => listeners.set(type, (listeners.get(type) ?? 0) - 1),
  };
  return { root: root as unknown as Document, dispatched, listeners };
}

describe("hud idle", () => {
  test("nothing open: the HUD may hide and nothing is pressed", () => {
    const { root, dispatched } = stubDocument([]);
    expect(settleHudForIdle(root)).toBe(true);
    expect(dispatched).toEqual([]);
  });

  test("an open track menu is closed by a press outside, and the HUD may hide", () => {
    const { root, dispatched, listeners } = stubDocument([".track-popover"]);
    expect(settleHudForIdle(root)).toBe(true);
    expect(dispatched).toEqual([
      { type: "pointerdown", bubbles: true, button: -1 },
      { type: "mousedown", bubbles: true, button: -1 },
    ]);
    // The stopper that keeps the press from waking the HUD is gone again.
    expect([...listeners.values()].every((count) => count === 0)).toBe(true);
  });

  test("a panel holds the HUD up and nothing is pressed", () => {
    for (const panel of [".modal", ".settings-side-panel", ".playlist-drawer"]) {
      const { root, dispatched } = stubDocument([panel, ".track-popover"]);
      expect(settleHudForIdle(root)).toBe(false);
      expect(dispatched).toEqual([]);
    }
  });

  test("the right-click menu holds the HUD up and stays open", () => {
    const { root, dispatched } = stubDocument([".context-menu"]);
    expect(settleHudForIdle(root)).toBe(false);
    expect(dispatched).toEqual([]);
  });

  test("a drag holds the HUD up", () => {
    const { root } = stubDocument([".timeline--dragging"]);
    expect(settleHudForIdle(root)).toBe(false);
  });

  test("menus and panels do not overlap", () => {
    const menus = HUD_MENUS.split(", ");
    for (const panel of HUD_PANELS.split(", ")) expect(menus).not.toContain(panel);
  });
});
