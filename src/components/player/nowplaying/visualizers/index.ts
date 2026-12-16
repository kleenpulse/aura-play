/**
 * Now Playing's visualizers, and which one is chosen for each place: the
 * strip under the song's name, and the backdrop behind the whole view. The
 * defaults are the island's bars and the horizon glow behind them.
 * Chosen in Settings → Appearance → Now Playing; kept on this device.
 */
import { useSyncExternalStore } from "react";
import { AURORA } from "./aurora";
import { CLASSIC } from "./classic";
import { FORESIGHT } from "./foresight";
import { ISLAND_BARS } from "./island";
import { HORIZON_GLOW, SILK_RIBBON } from "./lightWaves";
import { NEBULA } from "./nebula";
import { RIPPLES } from "./ripples";
import { HORIZON, WATERFALL } from "./spectrogram";
import { STARFIELD } from "./starfield";
import type { Placement, VisualizerDef } from "./types";

export const OFF = "off";

/** In the order Settings lists them: the island first, then the ones that see ahead. */
export const VISUALIZERS: readonly VisualizerDef[] = [
  ISLAND_BARS,
  HORIZON,
  FORESIGHT,
  ...CLASSIC,
  HORIZON_GLOW,
  SILK_RIBBON,
  WATERFALL,
  AURORA,
  NEBULA,
  RIPPLES,
  STARFIELD,
];

export const DEFAULT_CHOICE: Record<Placement, string> = { strip: ISLAND_BARS.id, backdrop: HORIZON_GLOW.id };
const KEYS: Record<Placement, string> = { strip: "aura-np-visual-strip", backdrop: "aura-np-visual-backdrop" };
const listeners = new Set<() => void>();

export function visualizersFor(placement: Placement): VisualizerDef[] {
  return VISUALIZERS.filter((item) => item.placement === placement);
}

/** The chosen visualizer's id for a place, or `OFF`. An unknown id falls back to the default. */
export function visualChoice(placement: Placement): string {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(KEYS[placement]);
  } catch {
    saved = null;
  }
  if (saved === OFF) return OFF;
  return saved && visualizersFor(placement).some((item) => item.id === saved) ? saved : DEFAULT_CHOICE[placement];
}

export function setVisualChoice(placement: Placement, id: string): void {
  try {
    localStorage.setItem(KEYS[placement], id);
  } catch {
    // Storage full or blocked: the choice lasts for this session only.
  }
  for (const listener of listeners) listener();
}

/** The chosen id for a place (or `OFF`), following changes from this window and others. */
export function useVisualChoiceId(placement: Placement): string {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      const onStorage = (event: StorageEvent) => event.key === KEYS[placement] && listener();
      window.addEventListener("storage", onStorage);
      return () => {
        listeners.delete(listener);
        window.removeEventListener("storage", onStorage);
      };
    },
    () => visualChoice(placement),
  );
}

export function useVisualChoice(placement: Placement): VisualizerDef | null {
  const id = useVisualChoiceId(placement);
  return VISUALIZERS.find((item) => item.id === id) ?? null;
}
