/**
 * Aura: whether the Previously panel is open. It is opened from the right-click
 * menu and drawn above the control bar (see barToMenu.ts for the move).
 */

import { useSyncExternalStore } from "react";

let previouslyPanelOpen = false;
const listeners = new Set<() => void>();

export function isPreviouslyPanelOpen(): boolean {
  return previouslyPanelOpen;
}

export function setPreviouslyPanelOpen(open: boolean): void {
  if (previouslyPanelOpen === open) return;
  previouslyPanelOpen = open;
  listeners.forEach((listener) => listener());
}

let hosts = 0;

/**
 * The control bar's host reports itself here and gets its leave function.
 * Without a bar (mini player, float) there is nowhere to draw the panel, so
 * it can't be opened, and it closes when the last bar goes.
 */
export function mountPreviouslyPanelHost(): () => void {
  hosts += 1;
  return () => {
    hosts -= 1;
    if (hosts === 0) setPreviouslyPanelOpen(false);
  };
}

export function canOpenPreviouslyPanel(): boolean {
  return hosts > 0;
}

/**
 * Opens the Previously panel. A pick by keyboard is not pointer activity, so the
 * HUD the panel sits in is woken the way a pointer move wakes it.
 */
export function openPreviouslyPanel(): void {
  if (!canOpenPreviouslyPanel()) return;
  setPreviouslyPanelOpen(true);
  if (typeof window !== "undefined") window.dispatchEvent(new Event("mousemove"));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function usePreviouslyPanelOpen(): boolean {
  return useSyncExternalStore(subscribe, isPreviouslyPanelOpen);
}
