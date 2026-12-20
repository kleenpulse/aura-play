/**
 * Aura: entries that joined the right-click menu after a viewer may already
 * have arranged theirs.
 *
 * A saved menu holds only the entries it was saved with, so a new feature
 * would stay hidden from anyone who customised the menu before it existed.
 * Each entry listed here is put into a saved menu once, next to the entry it
 * belongs beside. Once that is noted, an entry the viewer removes stays removed.
 */

import type { LayoutEntry } from "./contextMenuLayout";
import type { MenuItemId } from "./contextMenuRegistry";

interface MenuAddition {
  id: MenuItemId;
  /** The new entry goes right after this one, or at the end if it is not in the menu. */
  after: MenuItemId;
  /** Storage key that records the entry was offered. */
  key: string;
}

export const MENU_ADDITIONS: readonly MenuAddition[] = [
  { id: "oracle", after: "ghosts", key: "aura-menu-added-oracle" },
  { id: "previously", after: "oracle", key: "aura-menu-added-previously" },
  { id: "ask_film", after: "previously", key: "aura-menu-added-ask-film" },
];

function wasOffered(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return true;
  }
}

/** A menu layout with every listed entry that `offered` does not rule out. */
export function withAdditions(layout: LayoutEntry[], offered: (key: string) => boolean): LayoutEntry[] {
  let next = layout;
  for (const addition of MENU_ADDITIONS) {
    if (offered(addition.key)) continue;
    if (next.some((entry) => entry.type === "item" && entry.id === addition.id)) continue;
    const entry: LayoutEntry = { type: "item", id: addition.id };
    const anchor = next.findIndex((item) => item.type === "item" && item.id === addition.after);
    next = anchor < 0 ? [...next, entry] : [...next.slice(0, anchor + 1), entry, ...next.slice(anchor + 1)];
  }
  return next;
}

/** Gives a saved menu the entries added since, until they are noted. */
export function addLaterEntries(layout: LayoutEntry[]): LayoutEntry[] {
  return withAdditions(layout, wasOffered);
}

/** Records that the menu has been offered every entry. Called once the menu is saved. */
export function noteLaterEntries(): void {
  try {
    for (const addition of MENU_ADDITIONS) localStorage.setItem(addition.key, "1");
  } catch {
    // Without storage the entries are simply not offered again.
  }
}
