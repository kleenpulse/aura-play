/**
 * Aura, Room weather: the light in the bars sits below the picture.
 *
 * mpv fills the bars at the picture's own brightness. A flat black layer over
 * each bar brings that down to the chosen level, so the eye still finds where
 * the picture ends. The falloff mask on the canvas does the fade to the
 * window's edge; this is only the step at the picture's edge, and it is drawn
 * with plain boxes so it stays sharp at any window size.
 */

import type { AmbientLayout } from "../../../utils/ambientSettingsUtils";
import { MIN_BAR_THRESHOLD_PX } from "./falloffMath";

/** A bar, in percent of the picture area's box. */
export interface DimBar {
  side: "top" | "bottom" | "left" | "right";
  left: number;
  top: number;
  width: number;
  height: number;
}

/** How dark the layer over the bars is, 0 (none) to 0.9. */
export function dimAlpha(level: number): number {
  if (!Number.isFinite(level)) return 0;
  const kept = Math.min(100, Math.max(10, level)) / 100;
  return Number((1 - kept).toFixed(3));
}

/** The bars around the picture. Top and bottom take the corners. */
export function dimBars(layout: AmbientLayout | null): DimBar[] {
  if (!layout || !(layout.w > 0) || !(layout.h > 0)) return [];
  const bar = (size: number, limit: number) => (size >= MIN_BAR_THRESHOLD_PX ? Math.min(size, limit) : 0);
  const top = bar(layout.mt, layout.h);
  const bottom = bar(layout.mb, layout.h - top);
  const left = bar(layout.ml, layout.w);
  const right = bar(layout.mr, layout.w - left);
  const x = (value: number) => (value / layout.w) * 100;
  const y = (value: number) => (value / layout.h) * 100;
  const middle = layout.h - top - bottom;

  const bars: DimBar[] = [];
  if (top > 0) bars.push({ side: "top", left: 0, top: 0, width: 100, height: y(top) });
  if (bottom > 0) bars.push({ side: "bottom", left: 0, top: y(layout.h - bottom), width: 100, height: y(bottom) });
  if (left > 0 && middle > 0) bars.push({ side: "left", left: 0, top: y(top), width: x(left), height: y(middle) });
  if (right > 0 && middle > 0) {
    bars.push({ side: "right", left: x(layout.w - right), top: y(top), width: x(right), height: y(middle) });
  }
  return bars;
}
