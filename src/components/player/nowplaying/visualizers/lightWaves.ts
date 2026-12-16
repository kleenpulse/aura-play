/**
 * Two backdrops of soft light that read the song a moment ahead, drawn by
 * WebGL shaders ported as they are from a sibling text-to-speech player:
 *
 * - Horizon glow: a liquid horizon of light along the bottom of the view.
 *   Deep at rest, it swells and lifts toward the centre as the sound
 *   rises, and its core runs toward white on the peaks. A swell gathers on
 *   the right just before a phrase or a hit arrives.
 * - Silk ribbon: blurred ribbons, one each for the lows, the mids and the
 *   highs. They lie as a calm band when paused.
 *
 * The source drew them in fixed blues and in rose, violet and cyan. Here
 * they take the song's art tint and the player's accent, as the aurora
 * does, so they sit in the same colour as the field around them.
 *
 * Both shaders get the same inputs:
 * - the song's level, three bands and onset, taken a few milliseconds ahead
 *   so the light lands on the beat;
 * - how much louder the next moment is (the anticipation);
 * - a 64-texel window of the song from 0.22 s behind to 0.30 s ahead,
 *   which the shaders read across the view.
 *
 * Their source read a speech timeline. Here a timeline is built once per
 * song from its map, normalized the same way, then scaled by `DRIVE`:
 * speech pauses between phrases, music stays loud, so only a song's
 * strongest moments should reach the white core. Both were made for a
 * short player card, so their canvas keeps a card's proportions: a band
 * along the bottom of the view (now-playing.css).
 */
import type { SongMap } from "../../../../utils/songAnalysis";
import { PRECISION, shaderVisual, unit } from "./gl";
import { ease, vivid, type Visual, type VisualFrame, type VisualizerDef } from "./types";

// ─── The song as a timeline ────────────────────────────

export interface LightTimeline {
  fps: number;
  frames: number;
  rms: Float32Array;
  low: Float32Array;
  mid: Float32Array;
  high: Float32Array;
  onset: Float32Array;
}

/** The map's bands split into lows, mids and highs, as the aurora splits them. */
const LOW: readonly [number, number] = [0, 7];
const MID: readonly [number, number] = [7, 19];
const HIGH: readonly [number, number] = [19, 32];
/** How hard music drives the light, against speech's 1. */
export const DRIVE = 0.72;

function percentile(values: Float32Array, at: number): number {
  let max = 0;
  for (const value of values) if (value > max) max = value;
  if (max <= 1e-7) return 1;
  const bins = new Uint32Array(256);
  const scale = 255 / max;
  const floor = max * 0.015;
  let active = 0;
  for (const value of values) {
    if (value <= floor) continue;
    active++;
    bins[Math.min(255, Math.floor(value * scale))]++;
  }
  if (active === 0) return max;
  const target = Math.max(1, Math.floor(active * at));
  let seen = 0;
  for (let bin = 0; bin < 256; bin++) {
    seen += bins[bin];
    if (seen >= target) return Math.max(((bin + 0.5) / 255) * max, max * 0.2);
  }
  return max;
}

/** Stretches a channel so its loud moments reach 1, with a floor and a gamma. */
function normalize(channel: Float32Array, ref: number, floorRatio: number, gamma: number) {
  const safe = Math.max(ref, 1e-6);
  const floor = safe * floorRatio;
  const span = Math.max(safe - floor, 1e-6);
  for (let index = 0; index < channel.length; index++) {
    const linear = Math.min(1, Math.max(0, (channel[index] - floor) / span));
    channel[index] = linear > 0 ? Math.pow(linear, gamma) : 0;
  }
}

/** The song's level, three bands and onsets, frame by frame, each 0..1 against the song's own loud parts. */
export function lightTimeline(map: SongMap): LightTimeline {
  const { fps, frames, bands, data } = map;
  const rms = new Float32Array(frames);
  const low = new Float32Array(frames);
  const mid = new Float32Array(frames);
  const high = new Float32Array(frames);
  const mean = (frame: number, [from, to]: readonly [number, number]) => {
    const end = Math.min(to, bands);
    let sum = 0;
    for (let band = from; band < end; band++) sum += data[frame * bands + band];
    return end > from ? sum / ((end - from) * 255) : 0;
  };
  for (let frame = 0; frame < frames; frame++) {
    low[frame] = mean(frame, LOW);
    mid[frame] = mean(frame, MID);
    high[frame] = mean(frame, HIGH);
    rms[frame] = mean(frame, [0, bands]);
  }
  const rmsRef = percentile(rms, 0.96);
  normalize(low, Math.max(percentile(low, 0.96), rmsRef * 0.45), 0.04, 0.72);
  normalize(mid, Math.max(percentile(mid, 0.96), rmsRef * 0.55), 0.035, 0.68);
  normalize(high, Math.max(percentile(high, 0.95), rmsRef * 0.24), 0.045, 0.75);
  normalize(rms, rmsRef, 0.035, 0.68);
  for (const channel of [rms, low, mid, high]) for (let index = 0; index < frames; index++) channel[index] *= DRIVE;

  const onset = new Float32Array(frames);
  const back = Math.max(1, Math.round(fps * 0.025));
  for (let frame = 0; frame < frames; frame++) {
    const before = Math.max(0, frame - back);
    const rise = (channel: Float32Array) => Math.max(0, channel[frame] - channel[before]);
    onset[frame] = Math.min(1, (rise(rms) * 1.45 + rise(mid) * 0.9 + rise(high) * 0.75) * 1.35);
  }
  return { fps, frames, rms, low, mid, high, onset };
}

const timelines = new WeakMap<SongMap, LightTimeline>();

function timelineFor(map: SongMap): LightTimeline {
  let timeline = timelines.get(map);
  if (!timeline) {
    timeline = lightTimeline(map);
    timelines.set(map, timeline);
  }
  return timeline;
}

/** A channel at `seconds`, between its two nearest frames; silence outside the song. */
export function sampleChannel(channel: Float32Array, fps: number, seconds: number): number {
  const at = seconds * fps;
  const frame = Math.floor(at);
  if (frame < 0 || frame >= channel.length) return 0;
  const next = frame + 1 < channel.length ? channel[frame + 1] : 0;
  return channel[frame] + (next - channel[frame]) * (at - frame);
}

/** How far ahead the light reads, so it lands on the beat rather than after it. */
const LEAD = 0.058;
/** How far ahead the anticipation looks for a rise. */
const LOOKAHEAD = 0.135;
const KERNEL = [
  [-0.024, 0.14],
  [-0.008, 0.25],
  [0.008, 0.29],
  [0.026, 0.2],
  [0.048, 0.12],
] as const;

export interface LightFrame {
  level: number;
  anticipation: number;
  low: number;
  mid: number;
  high: number;
  onset: number;
}

/** The light's inputs at `seconds`, read a little ahead. */
export function anticipatedFrame(timeline: LightTimeline, seconds: number): LightFrame {
  const { fps } = timeline;
  const centre = seconds + LEAD;
  let [level, low, mid, high] = [0, 0, 0, 0];
  for (const [offset, weight] of KERNEL) {
    level += sampleChannel(timeline.rms, fps, centre + offset) * weight;
    low += sampleChannel(timeline.low, fps, centre + offset) * weight;
    mid += sampleChannel(timeline.mid, fps, centre + offset) * weight;
    high += sampleChannel(timeline.high, fps, centre + offset) * weight;
  }
  const onset = Math.max(sampleChannel(timeline.onset, fps, seconds + LEAD * 0.75), sampleChannel(timeline.onset, fps, seconds + LEAD * 1.05) * 0.85);
  const coming = Math.max(sampleChannel(timeline.rms, fps, seconds + LOOKAHEAD * 0.8), sampleChannel(timeline.rms, fps, seconds + LOOKAHEAD * 1.35) * 0.92);
  const rising = Math.max(0, coming - level * 0.72);
  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  return { level: clamp(level), anticipation: clamp(coming * 0.55 + rising * 0.85), low: clamp(low), mid: clamp(mid), high: clamp(high), onset: clamp(onset) };
}

/** Texels in the window the shaders read across the view. */
export const WINDOW_TEXELS = 64;
const WINDOW_PAST = 0.22;
const WINDOW_AHEAD = 0.3;

/** The window around `seconds` as RGBA bytes: lows, mids, highs, and level with a touch of onset. */
export function fillWindow(timeline: LightTimeline, seconds: number, out: Uint8Array): Uint8Array {
  const texels = out.length >> 2;
  const start = seconds + LEAD - WINDOW_PAST;
  const span = WINDOW_PAST + WINDOW_AHEAD;
  const { fps } = timeline;
  for (let texel = 0; texel < texels; texel++) {
    const t = start + (texels > 1 ? texel / (texels - 1) : 0) * span;
    out[texel * 4] = Math.round(sampleChannel(timeline.low, fps, t) * 255);
    out[texel * 4 + 1] = Math.round(sampleChannel(timeline.mid, fps, t) * 255);
    out[texel * 4 + 2] = Math.round(sampleChannel(timeline.high, fps, t) * 255);
    out[texel * 4 + 3] = Math.round(Math.min(1, sampleChannel(timeline.rms, fps, t) + sampleChannel(timeline.onset, fps, t) * 0.25) * 255);
  }
  return out;
}

// ─── The shaders ───────────────────────────────────────

const INPUTS = `${PRECISION}
uniform vec2 uResolution;
uniform float uTime;
uniform float uLevel;
uniform float uAnticipation;
uniform vec3 uBands;
uniform float uOnset;
uniform float uActivity;
uniform float uReducedMotion;
uniform sampler2D uWave;
// The song's art tint and the player's accent, made bright enough to glow.
uniform vec3 uTint;
uniform vec3 uAccent;

float sq(float v) { return v * v; }

// Interleaved gradient noise: a dither, so dark gradients never band.
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }

// The window, widely smoothed, at x across the view.
vec4 sampleWave(float u) {
  float dx = 1.0 / 64.0;
  vec4 s0 = texture2D(uWave, vec2(clamp(u - dx * 5.0, 0.0, 1.0), 0.5));
  vec4 s1 = texture2D(uWave, vec2(clamp(u - dx * 2.5, 0.0, 1.0), 0.5));
  vec4 s2 = texture2D(uWave, vec2(clamp(u, 0.0, 1.0), 0.5));
  vec4 s3 = texture2D(uWave, vec2(clamp(u + dx * 2.5, 0.0, 1.0), 0.5));
  vec4 s4 = texture2D(uWave, vec2(clamp(u + dx * 5.0, 0.0, 1.0), 0.5));
  return s0 * 0.12 + s1 * 0.22 + s2 * 0.32 + s3 * 0.22 + s4 * 0.12;
}
`;

const HORIZON_FRAGMENT = `${INPUTS}
// A smooth rolling undulation along x.
float liquidWave(float x, float t, float speed) {
  float w1 = sin(x * 3.14159265 * 1.85 - t * 1.55 * speed);
  float w2 = sin(x * 3.14159265 * 3.25 + t * 1.08 * speed + 1.4) * 0.52;
  float w3 = cos(x * 3.14159265 * 5.10 - t * 1.95 * speed + 2.7) * 0.24;
  return (w1 + w2 + w3) / 1.76;
}

void main() {
  vec2 uv = gl_FragCoord.xy / uResolution;
  float y = uv.y;
  float t = uTime * mix(1.0, 0.18, uReducedMotion);
  float active = clamp(uActivity, 0.0, 1.0);

  // A broad arch, full across the bottom, lifting gently toward the centre.
  float centerArch = 0.84 + 0.16 * sin(uv.x * 3.14159265);
  vec4 w = sampleWave(uv.x);
  float localLow = w.r;
  float localMid = w.g;
  float localHigh = w.b;
  float localEnv = w.a;

  float energy = mix(uLevel, localEnv, 0.42);
  float speech = clamp(energy * active, 0.0, 1.0);
  float preSwell = clamp(uAnticipation * active, 0.0, 1.0);

  float flowA = liquidWave(uv.x, t, 1.0);
  float flowB = liquidWave(uv.x * 1.2 + 0.18, t * 1.14 + 2.9, 1.12);
  float flowC = liquidWave(uv.x * 0.8 - 0.12, t * 0.72 + 5.2, 0.85);

  float baseHeight = mix(0.24, 0.36, active) + preSwell * 0.11;
  float crestMain = (baseHeight + speech * 0.32 + localMid * active * 0.12 + uOnset * active * 0.09) * centerArch
    + flowA * (0.028 + speech * 0.085 + preSwell * 0.025) * centerArch;
  float crestInner = (mix(0.11, 0.21, active) + speech * 0.26 + localHigh * active * 0.11 + uOnset * active * 0.10) * centerArch
    + flowB * (0.018 + speech * 0.068) * centerArch;
  float crestMist = (mix(0.44, 0.58, active) + (localLow * 0.22 + uBands.x * 0.20 + preSwell * 0.22) * active) * centerArch
    + flowC * (0.035 + speech * 0.075);

  float mistField = smoothstep(crestMist + 0.42, max(0.0, crestMist - 0.26), y);
  mistField = mistField * sqrt(max(mistField, 0.0001));
  float mainBody = smoothstep(0.0, 1.0, smoothstep(crestMain + 0.26, crestMain - 0.18, y));
  float brightCore = smoothstep(0.0, 1.0, smoothstep(crestInner + 0.18, crestInner - 0.12, y));

  float whitePeak = smoothstep(crestInner * 0.90 + 0.11, max(-0.05, crestInner * 0.30 - 0.08), y);
  float speakHot = clamp(speech * 1.10 + uOnset * 0.34 * active + localHigh * 0.28 * active, 0.0, 1.0);
  float whiteIntensity = whitePeak * smoothstep(0.08, 0.76, speakHot);

  float shimmer = 0.5 + 0.5 * sin(uv.x * 7.2 - t * 2.1 + flowA * 1.8);
  float crestGlow = exp(-sq((y - crestMain) / (0.11 + speech * 0.065))) * (0.26 + speech * 0.54 + preSwell * 0.22);

  // What is about to arrive swells softly on the right first.
  float rightSide = smoothstep(0.38, 0.78, uv.x);
  float approachMist = smoothstep(0.72, 0.0, y) * rightSide * preSwell * 0.26;

  // The source's ramp (midnight, cobalt, blue, sky, white), built from the tint.
  vec3 cDeepIndigo = uTint * 0.22;
  vec3 cCobalt = uTint * 0.62;
  vec3 cBlue = uTint;
  vec3 cSkyIce = mix(uTint, vec3(1.0), 0.6);
  vec3 cWhite = mix(vec3(1.0), uTint, 0.04);

  vec3 col = vec3(0.0);
  float alpha = 0.0;

  float mistAlpha = mistField * (0.50 + active * 0.32 + preSwell * 0.15);
  col += mix(cDeepIndigo, cCobalt, mistField * 0.72) * mistAlpha;
  alpha += mistAlpha * 0.78;

  vec3 bodyCol = mix(cCobalt, cBlue, clamp(mainBody * 0.85 + shimmer * 0.18, 0.0, 1.0));
  float bodyAlpha = mainBody * (0.66 + speech * 0.32);
  col = mix(col, bodyCol, clamp(bodyAlpha, 0.0, 1.0));
  alpha = max(alpha, bodyAlpha * 0.92);

  vec3 rimCol = mix(cBlue, cSkyIce, 0.38 + shimmer * 0.32 + localHigh * active * 0.26);
  col += rimCol * crestGlow * 0.48;
  alpha = clamp(alpha + crestGlow * 0.32, 0.0, 1.0);

  vec3 coreCol = mix(cBlue, cSkyIce, clamp(0.45 + speakHot * 0.55, 0.0, 1.0));
  col = mix(col, coreCol, brightCore * (0.44 + speakHot * 0.44));
  col = mix(col, cWhite, clamp(whiteIntensity * 0.92, 0.0, 0.95));
  alpha = clamp(alpha + brightCore * 0.34 + whiteIntensity * 0.24, 0.0, 1.0);

  col += mix(cCobalt, cSkyIce, 0.35) * approachMist;
  alpha = clamp(alpha + approachMist * 0.42, 0.0, 1.0);

  vec3 mapped = col / (vec3(1.0) + col * 0.14);
  alpha = clamp(alpha + (ign(gl_FragCoord.xy) - 0.5) / 255.0 * step(0.003, alpha), 0.0, 1.0);
  // Light on black: the canvas is blended with screen, so black adds nothing.
  gl_FragColor = vec4(clamp(mapped, 0.0, 1.0) * alpha, 1.0);
}
`;

const RIBBON_FRAGMENT = `${INPUTS}
void main() {
  vec2 uv = gl_FragCoord.xy / uResolution;
  // The ribbons lie across the middle, behind the song's name and controls.
  float y = (uv.y - 0.52) * 2.05;

  float edgeFade = smoothstep(0.0, 0.08, uv.x) * smoothstep(1.0, 0.92, uv.x);
  float focusX = 0.45;
  float distFocus = abs(uv.x - focusX);
  float focusBell = exp(-sq(distFocus / 0.42));
  float tightFocus = exp(-sq(distFocus / 0.22));

  vec4 w = sampleWave(uv.x);
  float localLow = w.r;
  float localMid = w.g;
  float localHigh = w.b;
  float localEnv = w.a;

  float ampEnv = mix(uLevel, localEnv, 0.48);
  float t = uTime * mix(1.0, 0.18, uReducedMotion);
  float active = clamp(uActivity, 0.0, 1.0);
  float preGlow = uAnticipation * active;
  float xScaled = (uv.x - focusX) * 6.2831853;

  float lowAmp = (0.06 + (localLow * 0.52 + uBands.x * 0.34 + preGlow * 0.16) * 0.58) * active * (0.48 + 0.52 * focusBell);
  float lowCurve = sin(xScaled * 1.25 - t * 1.85) * lowAmp + sin(xScaled * 2.2 + t * 1.1) * lowAmp * 0.26;

  float midAmp = (0.05 + (ampEnv * 0.64 + localMid * 0.28 + uOnset * 0.18) * 0.66) * active * (0.42 + 0.58 * focusBell);
  float midWaveA = sin(xScaled * 2.0 - t * 2.9) * 0.68 + sin(xScaled * 3.4 - t * 1.9 + 1.1) * 0.32;
  float midWaveB = sin(xScaled * 1.75 + t * 2.5 + 2.2) * 0.62 + cos(xScaled * 3.0 - t * 2.2) * 0.38;
  float midCurveA = midWaveA * midAmp;
  float midCurveB = -midWaveB * midAmp * 0.86;

  float highAmp = (0.03 + (localHigh * 0.56 + uBands.z * 0.34 + uOnset * 0.24) * 0.52) * active * (0.38 + 0.62 * focusBell);
  float highCurve = (sin(xScaled * 3.8 - t * 4.2) * 0.62 + sin(xScaled * 6.0 + t * 3.1) * 0.38) * highAmp;

  float dLow = abs(y - lowCurve);
  float dMidA = abs(y - midCurveA);
  float dMidB = abs(y - midCurveB);
  float dHigh = abs(y - highCurve);
  float dCenter = abs(y);

  float bandSpan = max(0.14, abs(midCurveA - midCurveB) * 0.58 + ampEnv * 0.20 * active);
  float coreFill = exp(-sq(dCenter / (bandSpan + 0.22))) * (0.18 + ampEnv * 0.34 + preGlow * 0.16) * active * (0.45 + 0.55 * focusBell);

  float lowGlow = exp(-sq(dLow / (0.34 + localLow * 0.18))) * (0.36 + localLow * 0.42) * active;
  float lowCore = exp(-sq(dLow / 0.13)) * (0.26 + localLow * 0.36) * active;
  float midGlowA = exp(-sq(dMidA / (0.26 + ampEnv * 0.14))) * (0.40 + ampEnv * 0.48) * active;
  float midCoreA = exp(-sq(dMidA / 0.105)) * (0.34 + ampEnv * 0.44 + uOnset * 0.18) * active;
  float midGlowB = exp(-sq(dMidB / (0.28 + ampEnv * 0.14))) * (0.34 + ampEnv * 0.40) * active;
  float midCoreB = exp(-sq(dMidB / 0.115)) * (0.28 + ampEnv * 0.36) * active;
  float highGlow = exp(-sq(dHigh / 0.18)) * (0.24 + localHigh * 0.46 + uOnset * 0.24) * active;
  float highCore = exp(-sq(dHigh / 0.085)) * (0.22 + localHigh * 0.38 + uOnset * 0.22) * active;

  // A calm band of light when paused.
  float restBand = exp(-sq(dCenter / 0.22)) * mix(0.28, 0.10, active);

  float rightSide = smoothstep(focusX - 0.04, focusX + 0.26, uv.x) * smoothstep(0.98, 0.60, uv.x);
  float approachAura = exp(-sq(dCenter / (0.42 + preGlow * 0.20))) * rightSide * preGlow * 0.28;
  float focalAura = exp(-sq(dCenter / (0.50 + uLevel * 0.26))) * tightFocus * (uLevel * 0.26 + uOnset * 0.18 + preGlow * 0.14) * active;

  // The source's rose, violet and cyan, from the accent and the tint.
  vec3 cRose = uAccent;
  vec3 cViolet = uTint;
  vec3 cCyan = mix(mix(uTint, uAccent, 0.5), vec3(1.0), 0.3);
  vec3 cBlush = mix(uAccent, vec3(1.0), 0.7);
  vec3 cRest = uTint * 0.75;

  vec3 col = vec3(0.0);
  float alpha = 0.0;

  vec3 auraCol = mix(cViolet, cRose, 0.45 + 0.35 * sin(uv.x * 3.0 - t * 0.65));
  col += auraCol * (coreFill + focalAura);
  alpha += (coreFill + focalAura) * 0.65;
  col += mix(cViolet, cCyan, 0.35) * approachAura;
  alpha += approachAura * 0.55;

  vec3 lowCol = mix(cViolet, cRose, 0.52);
  col += lowCol * lowGlow + mix(lowCol, cBlush, 0.22) * lowCore;
  alpha += lowGlow * 0.48 + lowCore * 0.52;

  vec3 midBCol = mix(cRose, cViolet, 0.4 + 0.35 * uv.x);
  col += midBCol * midGlowB + mix(midBCol, cBlush, 0.28) * midCoreB;
  alpha += midGlowB * 0.44 + midCoreB * 0.56;

  vec3 midACol = mix(cRose, cCyan, clamp(localHigh * 0.52 + (uv.x - 0.35) * 0.42, 0.0, 0.62));
  col += midACol * midGlowA + mix(midACol, cBlush, 0.40) * midCoreA;
  alpha += midGlowA * 0.52 + midCoreA * 0.66;

  vec3 highCol = mix(cCyan, cBlush, 0.30 + 0.25 * uOnset);
  col += highCol * highGlow + mix(highCol, cBlush, 0.36) * highCore;
  alpha += highGlow * 0.36 + highCore * 0.50;

  col += cRest * restBand;
  alpha += restBand * 0.78;

  col *= edgeFade;
  alpha = clamp(alpha * edgeFade * 0.86, 0.0, 0.88);

  vec3 mapped = col / (vec3(1.0) + col * 0.46);
  alpha = clamp(alpha + (ign(gl_FragCoord.xy) - 0.5) / 255.0 * step(0.003, alpha), 0.0, 1.0);
  gl_FragColor = vec4(clamp(mapped, 0.0, 1.0) * alpha, 1.0);
}
`;

// ─── Driving them ──────────────────────────────────────

function lightWave(canvas: HTMLCanvasElement, name: string, fragment: string): Visual | null {
  const wave = new Uint8Array(WINDOW_TEXELS * 4);
  const st = { phase: 0, activity: 0, level: 0, anticipation: 0, low: 0, mid: 0, high: 0, onset: 0, pulse: 0 };
  return shaderVisual(canvas, name, fragment, (frame: VisualFrame, uniforms) => {
    const { dt, playing } = frame;
    let target: LightFrame = { level: 0, anticipation: 0, low: 0, mid: 0, high: 0, onset: 0 };
    if (playing && frame.map) {
      const timeline = timelineFor(frame.map);
      target = anticipatedFrame(timeline, frame.t);
      fillWindow(timeline, frame.t, wave);
    } else if (playing) {
      // No map yet (it is still being read): a slow breath.
      st.pulse += dt;
      const breath = 0.24 + 0.12 * Math.sin(st.pulse * 6);
      target = { ...target, level: breath, mid: breath };
      wave.fill(Math.round(breath * 95));
    } else {
      wave.fill(0);
    }

    if (frame.reduced) {
      // A still picture: the moment as it is, nothing eased.
      st.activity = playing ? 1 : 0;
      Object.assign(st, target);
    } else {
      st.activity = ease(st.activity, playing ? 1 : 0, dt, playing ? 11 : 5.5);
      const follow = (now: number, to: number, up: number, down: number) => ease(now, to, dt, to > now ? up : down);
      st.level = follow(st.level, target.level, 24, 10);
      st.anticipation = follow(st.anticipation, target.anticipation, 16, 8);
      st.low = follow(st.low, target.low, 20, 9);
      st.mid = follow(st.mid, target.mid, 24, 10);
      st.high = follow(st.high, target.high, 30, 14);
      st.onset = follow(st.onset, target.onset, 38, 13);
      st.phase += dt * (0.78 + st.level * 1.35 + st.high * 0.55);
    }

    uniforms.row("uWave", wave);
    uniforms.f1("uTime", st.phase);
    uniforms.f1("uLevel", st.level);
    uniforms.f1("uAnticipation", st.anticipation);
    uniforms.f3("uBands", st.low, st.mid, st.high);
    uniforms.f1("uOnset", st.onset);
    uniforms.f1("uActivity", st.activity);
    uniforms.f1("uReducedMotion", frame.reduced ? 1 : 0);
    uniforms.f3("uTint", ...unit(vivid(frame.colors.tint, 200)));
    uniforms.f3("uAccent", ...unit(vivid(frame.colors.accent, 200)));
    return playing || st.activity > 0.004;
  });
}

export const HORIZON_GLOW: VisualizerDef = {
  id: "horizon-glow",
  label: { en: "Horizon glow (WebGL)", ru: "Сияние горизонта (WebGL)" },
  placement: "backdrop",
  className: "np-visual--screen np-visual--band",
  create: (canvas) => lightWave(canvas, "Horizon glow", HORIZON_FRAGMENT),
};

export const SILK_RIBBON: VisualizerDef = {
  id: "silk-ribbon",
  label: { en: "Silk ribbon (WebGL)", ru: "Шёлковая лента (WebGL)" },
  placement: "backdrop",
  className: "np-visual--screen np-visual--band np-visual--silk",
  // Blurred by ten pixels anyway: half the pixels draw the same picture.
  resolution: 0.5,
  create: (canvas) => lightWave(canvas, "Silk ribbon", RIBBON_FRAGMENT),
};
