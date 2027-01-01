/**
 * Aura: whether the Videos page offers its two views, Folders and All videos.
 *
 * Off until the viewer asks for them: the page then always shows folders and
 * single videos together. The view picked last stays stored, so it comes back
 * when the tabs do.
 */
import { useSyncExternalStore } from "react";

const STORAGE_KEY = "l-mpv-video-tabs";

export function videoTabsShown(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function setVideoTabsShown(shown: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, String(shown));
  } catch {
    // Storage may be unavailable; the tabs then stay hidden.
  }
  window.dispatchEvent(new Event("l-mpv-settings-changed"));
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

export function useVideoTabs(): boolean {
  return useSyncExternalStore(subscribe, videoTabsShown, videoTabsShown);
}
