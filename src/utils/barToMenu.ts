/**
 * Aura: pin, screenshot, MediaInfo and Ghosts live in the right-click menu,
 * not in the control bar.
 *
 * The bar no longer draws the pin, screenshot and MediaInfo buttons and the
 * settings no longer offer them; the Ghosts button is gone and its panel opens
 * from the menu. A menu the viewer arranged before a move gets that move's
 * entries once, so nothing is lost with the buttons.
 */

import type { LayoutEntry } from "./contextMenuLayout";
import type { MenuItemId } from "./contextMenuRegistry";

const MOVED_BAR_BUTTONS = new Set(["alwaysOnTop", "screenshot", "mediaInfo"]);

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

interface BarMove {
  /** Storage key that records this move was made. */
  key: string;
  /** The menu entries that stand in for the buttons. */
  items: readonly MenuItemId[];
}

/** Each time buttons left the bar. A later move has its own key, so it still reaches a menu the earlier one already did. */
export const BAR_MOVES: readonly BarMove[] = [
  { key: "aura-bar-to-menu", items: ["screenshot", "ghosts", "always_on_top"] },
  { key: "aura-bar-to-menu-mediainfo", items: ["detailed_media_info"] },
];

/** Every menu entry that stands in for a button. */
export const MOVED_MENU_ITEMS: readonly MenuItemId[] = BAR_MOVES.flatMap((move) => move.items);

/**
 * A menu layout with every one of `items` in it. Missing ones go in after the
 * last of them already there, or as a group of their own at the end.
 */
export function addMovedItems(layout: LayoutEntry[], items: readonly MenuItemId[] = MOVED_MENU_ITEMS): LayoutEntry[] {
  const present = new Set(layout.flatMap((entry) => (entry.type === "item" ? [entry.id] : [])));
  const missing = items.filter((id) => !present.has(id)).map((id): LayoutEntry => ({ type: "item", id }));
  if (missing.length === 0) return layout;
  let last = -1;
  layout.forEach((entry, index) => {
    if (entry.type === "item" && items.includes(entry.id)) last = index;
  });
  if (last < 0) return [...layout, { type: "divider" }, ...missing];
  return [...layout.slice(0, last + 1), ...missing, ...layout.slice(last + 1)];
}

function alreadyMoved(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return true;
  }
}

/**
 * Records that this menu has had every move, so an entry removed later stays
 * removed. Called once the menu is saved: a failed save tries again next time.
 */
export function noteBarItemsMoved(): void {
  try {
    for (const move of BAR_MOVES) localStorage.setItem(move.key, "1");
  } catch {
    // Without storage the moves are simply not repeated.
  }
}

/** Gives a saved menu the entries of each move not yet noted. */
export function moveBarItemsIn(layout: LayoutEntry[]): LayoutEntry[] {
  let next = layout;
  for (const move of BAR_MOVES) {
    if (!alreadyMoved(move.key)) next = addMovedItems(next, move.items);
  }
  return next;
}
