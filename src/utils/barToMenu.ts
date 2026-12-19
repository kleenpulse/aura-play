/**
 * Aura: pin, screenshot and Ghosts live in the right-click menu, not in the
 * control bar.
 *
 * The bar no longer draws the pin and screenshot buttons and the settings no
 * longer offer them; the Ghosts button is gone and its panel opens from the
 * menu. A menu the viewer arranged before the move gets the three entries
 * once, so nothing is lost with the buttons.
 */

import type { LayoutEntry } from "./contextMenuLayout";
import type { MenuItemId } from "./contextMenuRegistry";

const MOVED_BAR_BUTTONS = new Set(["alwaysOnTop", "screenshot"]);

/** True for a control bar button that moved to the right-click menu. */
export function isMovedBarButton(id: string): boolean {
  return MOVED_BAR_BUTTONS.has(id);
}

/** The bar's shown-buttons record with the moved ones switched off. */
export function withoutMovedButtons(visible: Record<string, boolean>): Record<string, boolean> {
  const next = { ...visible };
  for (const id of MOVED_BAR_BUTTONS) next[id] = false;
  return next;
}

/** The menu entries that stand in for the buttons. */
export const MOVED_MENU_ITEMS: readonly MenuItemId[] = ["screenshot", "ghosts", "always_on_top"];

/**
 * A menu layout with every moved entry in it. Missing ones go in after the
 * last moved entry already there, or as a group of their own at the end.
 */
export function addMovedItems(layout: LayoutEntry[]): LayoutEntry[] {
  const present = new Set(layout.flatMap((entry) => (entry.type === "item" ? [entry.id] : [])));
  const missing = MOVED_MENU_ITEMS.filter((id) => !present.has(id)).map(
    (id): LayoutEntry => ({ type: "item", id }),
  );
  if (missing.length === 0) return layout;
  let last = -1;
  layout.forEach((entry, index) => {
    if (entry.type === "item" && MOVED_MENU_ITEMS.includes(entry.id)) last = index;
  });
  if (last < 0) return [...layout, { type: "divider" }, ...missing];
  return [...layout.slice(0, last + 1), ...missing, ...layout.slice(last + 1)];
}

const MOVED_KEY = "aura-bar-to-menu";

function alreadyMoved(): boolean {
  try {
    return localStorage.getItem(MOVED_KEY) === "1";
  } catch {
    return true;
  }
}

/**
 * Records that this menu has had the move, so an entry removed later stays
 * removed. Called once the menu is saved: a failed save tries again next time.
 */
export function noteBarItemsMoved(): void {
  try {
    localStorage.setItem(MOVED_KEY, "1");
  } catch {
    // Without storage the move is simply not repeated.
  }
}

/** Gives a saved menu the moved entries, until the move is noted. */
export function moveBarItemsIn(layout: LayoutEntry[]): LayoutEntry[] {
  return alreadyMoved() ? layout : addMovedItems(layout);
}
