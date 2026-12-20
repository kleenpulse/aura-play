/**
 * Aura: whether the Ask the film panel is open. It is opened by its shortcut
 * or from the right-click menu and drawn above the control bar.
 */

import { useSyncExternalStore } from "react";

let askFilmPanelOpen = false;
const listeners = new Set<() => void>();

export function isAskFilmPanelOpen(): boolean {
  return askFilmPanelOpen;
}

export function setAskFilmPanelOpen(open: boolean): void {
  if (askFilmPanelOpen === open) return;
  askFilmPanelOpen = open;
  listeners.forEach((listener) => listener());
}

let hosts = 0;

/**
 * The control bar's host reports itself here and gets its leave function.
 * Without a bar (mini player, float) there is nowhere to draw the panel, so
 * it can't be opened, and it closes when the last bar goes.
 */
export function mountAskFilmPanelHost(): () => void {
  hosts += 1;
  return () => {
    hosts -= 1;
    if (hosts === 0) setAskFilmPanelOpen(false);
  };
}

export function canOpenAskFilmPanel(): boolean {
  return hosts > 0;
}

/**
 * Opens the Ask the film panel. A shortcut is not pointer activity, so the
 * HUD the panel sits in is woken the way a pointer move wakes it.
 */
export function openAskFilmPanel(): void {
  if (!canOpenAskFilmPanel()) return;
  setAskFilmPanelOpen(true);
  if (typeof window !== "undefined") window.dispatchEvent(new Event("mousemove"));
}

/** The shortcut: opens the panel, or closes it when it is open. */
export function toggleAskFilmPanel(): void {
  if (askFilmPanelOpen) setAskFilmPanelOpen(false);
  else openAskFilmPanel();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAskFilmPanelOpen(): boolean {
  return useSyncExternalStore(subscribe, isAskFilmPanelOpen);
}
