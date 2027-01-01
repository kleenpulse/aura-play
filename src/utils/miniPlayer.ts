/**
 * The mini player: whether the card is up, where it sits, and the two things
 * that follow it as it moves. mpv is told to draw the picture inside the
 * card's video window (margins as fractions of the window), and the library
 * behind the card gets a hole cut at the same place so the picture shows
 * through.
 */
import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCustomHotkeys, getKeyDisplay, isKeyboardEventMatch } from "./hotkeyUtils";

// ─── Up or not ─────────────────────────────────────────

let mini = false;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function isMiniPlayer(): boolean {
  return mini;
}

export function setMiniPlayer(next: boolean) {
  if (mini === next) return;
  mini = next;
  emit();
}

export function useMiniPlayer(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => mini,
  );
}

/**
 * Back to the full player. The picture grows back first and the library
 * leaves after, so the card's corner never shows a small picture in a black
 * window.
 */
export async function expandMiniPlayer(): Promise<void> {
  await invoke("set_mini_player", { active: false }).catch(() => {});
  setMiniPlayer(false);
}

export function toggleMiniPlayer(): void {
  if (mini) void expandMiniPlayer();
  else setMiniPlayer(true);
}

/** True for the key bound to the mini player, which the library must let through. */
export function isMiniPlayerKey(event: KeyboardEvent): boolean {
  return (getCustomHotkeys().miniPlayer ?? []).some((code) => isKeyboardEventMatch(event, code));
}

/** "  (H)", or nothing when the action has no key. */
export function miniPlayerKeyHint(): string {
  const code = (getCustomHotkeys().miniPlayer ?? []).find((item) => !item.startsWith("Mouse"));
  return code ? `  (${getKeyDisplay(code)})` : "";
}

// ─── Geometry ──────────────────────────────────────────

export type Corner = "top-left" | "top-right" | "bottom-left" | "bottom-right";

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Viewport {
  width: number;
  height: number;
  /** Space taken at the top (the title bar), which the card stays below. */
  top: number;
}

export const CARD_WIDTH = 340;
/** A song card is one row, so it runs wider to leave room for the title. */
export const SONG_CARD_WIDTH = 400;
/** The strip of controls under the picture. */
export const STRIP_HEIGHT = 58;
/** A song's card has no picture window: cover, names and controls in one row. */
export const SONG_CARD_HEIGHT = 76;
export const INSET = 16;
export const CARD_RADIUS = 16;

const CORNERS: readonly Corner[] = ["top-left", "top-right", "bottom-left", "bottom-right"];
const CORNER_KEY = "aura-mini-corner";

export function savedCorner(): Corner {
  try {
    const value = localStorage.getItem(CORNER_KEY) as Corner | null;
    return value && CORNERS.includes(value) ? value : "bottom-right";
  } catch {
    return "bottom-right";
  }
}

export function saveCorner(corner: Corner) {
  try {
    localStorage.setItem(CORNER_KEY, corner);
  } catch {
    /* not remembered, nothing else lost */
  }
}

/** Height of the picture window: the film's shape, kept between letterbox and square. */
export function pictureHeight(aspect: number, width = CARD_WIDTH): number {
  const shape = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9;
  return Math.round(Math.min(width, Math.max(width / 2.4, width / shape)));
}

/** The whole card, placed in a corner, never over the title bar or off screen. */
export function cardBox(corner: Corner, viewport: Viewport, size: { width: number; height: number }): Box {
  const width = Math.min(size.width, Math.max(120, viewport.width - INSET * 2));
  const height = Math.min(size.height, Math.max(60, viewport.height - viewport.top - INSET * 2));
  const left = corner.endsWith("left");
  const top = corner.startsWith("top");
  return {
    x: left ? INSET : viewport.width - INSET - width,
    y: top ? viewport.top + INSET : viewport.height - INSET - height,
    width,
    height,
  };
}

/** The corner a card let go at this centre point slides to. */
export function nearestCorner(centreX: number, centreY: number, viewport: Viewport): Corner {
  const vertical = centreY < viewport.top + (viewport.height - viewport.top) / 2 ? "top" : "bottom";
  const horizontal = centreX < viewport.width / 2 ? "left" : "right";
  return `${vertical}-${horizontal}`;
}

/** A card anywhere in the window, pulled back inside it. */
export function keepInside(box: Box, viewport: Viewport): Box {
  return {
    ...box,
    x: Math.min(Math.max(box.x, 0), Math.max(0, viewport.width - box.width)),
    y: Math.min(Math.max(box.y, viewport.top), Math.max(viewport.top, viewport.height - box.height)),
  };
}

export interface Margins {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** What mpv cuts from each side of the window so the picture fills `picture`. */
export function videoMargins(picture: Box, viewport: { width: number; height: number }): Margins {
  if (viewport.width <= 0 || viewport.height <= 0) return { left: 0, top: 0, right: 0, bottom: 0 };
  const fraction = (value: number, of: number) => Math.min(1, Math.max(0, value / of));
  return {
    left: fraction(picture.x, viewport.width),
    top: fraction(picture.y, viewport.height),
    right: fraction(viewport.width - picture.x - picture.width, viewport.width),
    bottom: fraction(viewport.height - picture.y - picture.height, viewport.height),
  };
}

/**
 * The library's outline with the picture window cut out: the whole window,
 * then the window rounded at its top corners only (the control strip sits
 * under its bottom edge). Drawn even-odd, so the inner shape is a hole.
 */
export function holePath(picture: Box, viewport: { width: number; height: number }, radius = CARD_RADIUS): string {
  const r = Math.max(0, Math.min(radius, picture.width / 2, picture.height / 2));
  const { x, y, width: w, height: h } = picture;
  const n = (value: number) => Math.round(value * 100) / 100;
  return [
    `M0 0H${n(viewport.width)}V${n(viewport.height)}H0Z`,
    `M${n(x)} ${n(y + r)}`,
    `A${n(r)} ${n(r)} 0 0 1 ${n(x + r)} ${n(y)}`,
    `H${n(x + w - r)}`,
    `A${n(r)} ${n(r)} 0 0 1 ${n(x + w)} ${n(y + r)}`,
    `V${n(y + h)}H${n(x)}Z`,
  ].join("");
}

// ─── The hole and the picture follow the card ──────────

let library: HTMLElement | null = null;

/** The library registers its root, so the card can cut its hole there. */
export function registerLibrary(element: HTMLElement | null) {
  library = element;
}

/**
 * Cuts the picture window out of the library, or closes the hole.
 *
 * While there is a hole the library is a layer of its own. Left to itself the
 * WebView splits it up for a tile's hover animation and joins it again
 * afterwards, and then keeps pixels painted without the hole: the library
 * covers the film, in full or in part, until something else moves. Opacity
 * rather than transform, which would also re-anchor the menus inside.
 */
export function setLibraryHole(picture: Box | null) {
  if (!library) return;
  library.style.willChange = picture ? "opacity" : "";
  library.style.clipPath = picture ? `path(evenodd, "${holePath(picture, { width: window.innerWidth, height: window.innerHeight })}")` : "";
}

/** Tells mpv where the picture goes; null shows a song's card, with no picture window. */
export function placeVideo(picture: Box | null): Promise<void> {
  const margins = picture ? videoMargins(picture, { width: window.innerWidth, height: window.innerHeight }) : null;
  return invoke<void>("set_mini_player", { active: true, margins }).catch(() => {});
}
