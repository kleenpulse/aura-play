/**
 * Float: the whole window becomes a small always-on-top player in a corner
 * of the screen. The window change itself happens in Rust (set_float_mode),
 * which remembers the window as it was and puts it back on the way out.
 *
 * `html[data-float]` is set while floating, so styles can drop the title bar
 * and the full controls without each component asking.
 */
import { useEffect, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCustomHotkeys, getKeyDisplay } from "./hotkeyUtils";
import { expandMiniPlayer, isMiniPlayer } from "./miniPlayer";

let floating = false;
let busy = false;
/** The film shape the float window was last given, so the same one is not sent twice. */
let shape = 0;
const listeners = new Set<() => void>();

function set(next: boolean) {
  if (floating === next) return;
  floating = next;
  document.documentElement.toggleAttribute("data-float", next);
  for (const listener of listeners) listener();
}

export function isFloatMode(): boolean {
  return floating;
}

export function useFloatMode(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => floating,
  );
}

/** A film's width over height, or 16:9 when it has no usable picture. */
export function floatAspect(width: number | undefined, height: number | undefined): number {
  return width && height && width > 0 && height > 0 ? width / height : 16 / 9;
}

/**
 * Floats the window. The mini card goes back to the full player first, so
 * the float window shows the film and not the library. Answers whether the
 * window now floats.
 */
export async function enterFloat(aspect: number): Promise<boolean> {
  if (floating || busy) return floating;
  busy = true;
  try {
    if (isMiniPlayer()) await expandMiniPlayer();
    set(await invoke<boolean>("set_float_mode", { active: true, aspect }));
    if (floating) shape = aspect;
  } catch (error) {
    console.error("Float mode:", error);
  } finally {
    busy = false;
  }
  return floating;
}

/** Puts the window back exactly as it was before Float. */
export async function exitFloat(): Promise<void> {
  if (!floating || busy) return;
  busy = true;
  try {
    set(await invoke<boolean>("set_float_mode", { active: false }));
  } catch (error) {
    console.error("Float mode:", error);
    set(false);
  } finally {
    busy = false;
  }
}

export function toggleFloat(aspect: number): void {
  if (floating) void exitFloat();
  else void enterFloat(aspect);
}

/** A new film while floating: same width and corner, the new film's shape. */
export function refitFloat(aspect: number): void {
  if (!floating || !(aspect > 0) || Math.abs(aspect - shape) < 0.005) return;
  shape = aspect;
  void invoke("refit_float", { aspect }).catch(() => {});
}

/**
 * While floating, the window takes each film's shape (the next episode, a
 * rotated clip), whether or not the normal window follows the video.
 * Sizes from mpv are the displayed ones, so anamorphic films come out right.
 */
export function useFloatFollowsFilm(width: number | undefined, height: number | undefined): void {
  const floating = useFloatMode();
  const aspect = width && height && width > 0 && height > 0 ? width / height : 0;
  useEffect(() => {
    if (floating && aspect) refitFloat(aspect);
  }, [floating, aspect]);
}

/** "  (J)", or nothing when the action has no key. */
export function floatKeyHint(): string {
  const code = (getCustomHotkeys().floatMode ?? []).find((item) => !item.startsWith("Mouse"));
  return code ? `  (${getKeyDisplay(code)})` : "";
}
