/**
 * Aura: the fill a glass surface takes where it leaves the picture.
 *
 * mpv's shader draws the glass only inside the picture. Where a surface
 * reaches into the bars beside it (black, or the ambient blur), the page
 * paints a flat stand-in, and that stand-in has to be the colour the shader
 * would have produced there, or the surface changes colour at the picture's
 * edge. The numbers below follow floating_glass.glsl for a dark scene.
 */

export interface GlassTint {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** Clear glass is the scene under a flat black layer at 50% (`g *= 0.50`). */
const CLEAR_FILL = "rgba(0, 0, 0, 0.5)";

/** `filter_strength` and `pigment_base` of the shader, at their dark-scene ends. */
const FILTER_STRENGTH = 0.56;
const PIGMENT = 0.13;

/**
 * Tinted glass multiplies the scene by a filter and then mixes a little of
 * the tint in. One flat layer can't multiply, so it takes the filter's mean
 * as its darkness and carries the pigment as its colour: over black that is
 * exactly the shader's result, over the ambient blur it is the same depth.
 */
export function glassBarFill(tint: GlassTint): string {
  if (!(tint.a > 0.005)) return CLEAR_FILL;
  const channels = [tint.r, tint.g, tint.b];
  const target = channels.map((value) => Math.min(1, Math.max(0, value * 1.62 + 0.16)));
  const meanTarget = (target[0] + target[1] + target[2]) / 3;
  const kept = 1 - FILTER_STRENGTH * tint.a * (1 - meanTarget);
  const pigment = PIGMENT * tint.a;
  const alpha = 1 - kept * (1 - pigment);
  const [r, g, b] = channels.map((value) => Math.round(Math.min(1, (value * pigment) / alpha) * 255));
  return `rgba(${r}, ${g}, ${b}, ${Number(alpha.toFixed(3))})`;
}

let applied = "";

/** Hands the fill to the stylesheet (src/styles/aura/glass-bars.css). */
export function applyGlassBarFill(root: HTMLElement, tint: GlassTint): void {
  const fill = glassBarFill(tint);
  if (fill === applied) return;
  applied = fill;
  root.style.setProperty("--aura-glass-bar-fill", fill);
}
