export const VOLUME_FEEDBACK_EVENT = "l-mpv-volume-feedback";
export const VOLUME_INDICATOR_STORAGE_KEY = "l-mpv-volume-indicator-enabled";
export const VOLUME_INDICATOR_STYLE_KEY = "l-mpv-volume-indicator-style";
export const VOLUME_INDICATOR_CORNER_KEY = "l-mpv-volume-indicator-corner";
/** Before the style setting there was one switch between the ruler and the card. */
const LEGACY_OSD_KEY = "l-mpv-volume-osd";

export const VOLUME_INDICATOR_STYLES = ["number", "ruler", "card"] as const;
export type VolumeIndicatorStyle = (typeof VOLUME_INDICATOR_STYLES)[number];
export const DEFAULT_VOLUME_INDICATOR_STYLE: VolumeIndicatorStyle = "number";

export const VOLUME_INDICATOR_CORNERS = ["top-left", "top-right"] as const;
export type VolumeIndicatorCorner = (typeof VOLUME_INDICATOR_CORNERS)[number];
export const DEFAULT_VOLUME_INDICATOR_CORNER: VolumeIndicatorCorner = "top-right";

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function parseVolumeIndicatorStyle(value: unknown): VolumeIndicatorStyle | null {
  return VOLUME_INDICATOR_STYLES.includes(value as VolumeIndicatorStyle) ? (value as VolumeIndicatorStyle) : null;
}

export function parseVolumeIndicatorCorner(value: unknown): VolumeIndicatorCorner | null {
  return VOLUME_INDICATOR_CORNERS.includes(value as VolumeIndicatorCorner) ? (value as VolumeIndicatorCorner) : null;
}

/**
 * Settings saved before the style existed have no style key. Someone who had
 * switched the old indicator on keeps the look they chose; everyone else gets
 * the number.
 */
export function getVolumeIndicatorStyle(): VolumeIndicatorStyle {
  const saved = parseVolumeIndicatorStyle(read(VOLUME_INDICATOR_STYLE_KEY));
  if (saved) return saved;
  if (read(VOLUME_INDICATOR_STORAGE_KEY) !== "true") return DEFAULT_VOLUME_INDICATOR_STYLE;
  return read(LEGACY_OSD_KEY) === "true" ? "card" : "ruler";
}

/**
 * On unless switched off. The old indicator was off unless switched on, so an
 * "off" saved without a style is the old default, not a choice, and is ignored.
 */
export function isVolumeIndicatorEnabled(): boolean {
  if (!parseVolumeIndicatorStyle(read(VOLUME_INDICATOR_STYLE_KEY))) return true;
  return read(VOLUME_INDICATOR_STORAGE_KEY) !== "false";
}

export function getVolumeIndicatorCorner(): VolumeIndicatorCorner {
  return parseVolumeIndicatorCorner(read(VOLUME_INDICATOR_CORNER_KEY)) ?? DEFAULT_VOLUME_INDICATOR_CORNER;
}

/** Writes both keys, so a choice made here is never read as an old default again. */
function save(enabled: boolean, style: VolumeIndicatorStyle): void {
  localStorage.setItem(VOLUME_INDICATOR_STORAGE_KEY, String(enabled));
  localStorage.setItem(VOLUME_INDICATOR_STYLE_KEY, style);
  window.dispatchEvent(new Event("l-mpv-settings-changed"));
}

export function setVolumeIndicatorEnabled(enabled: boolean): void {
  save(enabled, getVolumeIndicatorStyle());
}

export function setVolumeIndicatorStyle(style: VolumeIndicatorStyle): void {
  save(isVolumeIndicatorEnabled(), style);
}

export function setVolumeIndicatorCorner(corner: VolumeIndicatorCorner): void {
  localStorage.setItem(VOLUME_INDICATOR_CORNER_KEY, corner);
  window.dispatchEvent(new Event("l-mpv-settings-changed"));
}

/** Explicit user feedback; restoring settings and playback polling stay silent. */
export function triggerVolumeFeedback(volume: number): void {
  if (!isVolumeIndicatorEnabled() || !Number.isFinite(volume)) return;
  window.dispatchEvent(new CustomEvent<number>(VOLUME_FEEDBACK_EVENT, {
    detail: Math.max(0, Math.min(150, volume)),
  }));
}
