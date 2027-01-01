/**
 * Aura: whether upscaling stays as it was left when the player starts again.
 *
 * On unless the viewer turns it off. The player then starts with upscaling off
 * each time, and since all windows share the choice, so does each new window.
 */
import { useSyncExternalStore } from "react";

const STORAGE_KEY = "l-mpv-keep-upscaling";

export function keepsUpscaling(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== "false";
  } catch {
    return true;
  }
}

export function setKeepsUpscaling(keep: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, String(keep));
  } catch {
    // Storage may be unavailable; upscaling is then not remembered either.
  }
  window.dispatchEvent(new Event("l-mpv-settings-changed"));
}

/** Runs once when a player window starts, before a film is open. */
export function startUpscaling(): void {
  if (!keepsUpscaling()) localStorage.setItem("l-mpv-upscale-mode", "off");
}

function subscribe(changed: () => void): () => void {
  window.addEventListener("l-mpv-settings-changed", changed);
  // Changed in another window of the player.
  window.addEventListener("storage", changed);
  return () => {
    window.removeEventListener("l-mpv-settings-changed", changed);
    window.removeEventListener("storage", changed);
  };
}

export function useKeepsUpscaling(): boolean {
  return useSyncExternalStore(subscribe, keepsUpscaling, keepsUpscaling);
}
