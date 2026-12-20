/**
 * Aura: when the HUD may hide.
 *
 * The idle timer (3 s still, or 1.2 s after the pointer leaves the window)
 * used to wait for good whenever any menu was open, so one forgotten track
 * menu kept the whole HUD on screen. Small menus that open from the HUD now
 * close when it hides. Panels the viewer is working in still hold it up, and
 * so does the right-click menu: it is opened on purpose and read at leisure.
 * A bar panel that is typed in and read (Ask the film) marks itself as held.
 */

/** Menus that open from the HUD and close on a press outside them. */
export const HUD_MENUS = ".track-popover, .controls-overflow";

/** Panels the viewer is working in, and the right-click menu: the HUD stays up while one is open. */
export const HUD_PANELS =
  ".modal, .settings-side-panel, .playlist-drawer, .chapters-modal-overlay, .subtitles-modal-overlay, .context-menu, .bar-panel--held";

/** A drag on the timeline or a glass surface holds the HUD up. */
const HUD_DRAGS = "[data-liquid-glass-drag], .timeline--dragging";

/**
 * Readies the HUD to hide: closes any open HUD menu and returns true, or
 * returns false when a panel or the right-click menu is open or a drag is
 * under way.
 */
export function settleHudForIdle(root: Document = document): boolean {
  if (root.querySelector(HUD_PANELS) || root.querySelector(HUD_DRAGS)) return false;
  if (root.querySelector(HUD_MENUS)) pressOutside(root);
  return true;
}

/**
 * Each menu closes through its own outside-press listener. The press starts
 * at <html> and bubbles to the document, where a listener added just now (so
 * it runs after every menu's) stops it: the window's activity listeners,
 * which would wake the HUD again, never see it. button -1 is "no button", so
 * the glass light does not take it for a held press.
 */
function pressOutside(root: Document) {
  const view = root.defaultView;
  if (!view) return;
  const init = { bubbles: true, cancelable: true, button: -1 };
  for (const event of [new view.PointerEvent("pointerdown", init), new view.MouseEvent("mousedown", init)]) {
    root.addEventListener(event.type, stop);
    root.documentElement.dispatchEvent(event);
    root.removeEventListener(event.type, stop);
  }
}

function stop(event: Event) {
  event.stopPropagation();
}
