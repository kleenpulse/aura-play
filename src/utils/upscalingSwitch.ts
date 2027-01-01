/**
 * Aura: one press turns upscaling on or off. Used by the button in the control
 * bar and by the U key when no model is starred.
 *
 * The stored choice is shared by all windows of the player, and a film keeps
 * its filter whatever another window does. So the switch goes by what was last
 * applied in this window, which the backend reports (useUpscaleLive).
 */
import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { ModelFileItem, UpscaleSettings } from "../components/upscale/types";
import { showOsd } from "../hooks/useOsd";
import { getDict, getEffectiveLocale } from "../i18n";
import { getFavoriteModel } from "./favoriteModel";
import { upscaleErrorMessage, withUsableModel } from "./upscaleCompatibility";
import { upscalingSwitchText } from "./upscalingSwitchText";

let onHere = false;
let busy = false;
const listeners = new Set<() => void>();

export function isUpscalingHere(): boolean {
  return onHere;
}

export function setUpscalingHere(on: boolean): void {
  onHere = on;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useUpscalingHere(): boolean {
  return useSyncExternalStore(subscribe, isUpscalingHere, isUpscalingHere);
}

/** Turns on with the model used last, else the starred one, else the first. */
export async function toggleUpscaling(): Promise<void> {
  if (busy) return;
  busy = true;
  const dict = getDict(getEffectiveLocale());
  const asked: UpscaleSettings = {
    mode: onHere ? "off" : "ai",
    active_slot: Number(localStorage.getItem("l-mpv-upscale-slot") || 1001),
    backend: localStorage.getItem("l-mpv-upscale-backend") === "TensorRT" ? "TensorRT" : "DirectML",
    selected_model: localStorage.getItem("l-mpv-upscale-selected-model") || "",
  };
  try {
    const models = asked.mode === "ai" ? await invoke<ModelFileItem[]>("scan_onnx_models") : [];
    const settings = withUsableModel(asked, models, getFavoriteModel());
    await invoke("apply_upscale_settings", { settings });
    localStorage.setItem("l-mpv-upscale-mode", settings.mode);
    localStorage.setItem("l-mpv-upscale-slot", String(settings.active_slot));
    localStorage.setItem("l-mpv-upscale-selected-model", settings.selected_model);
    setUpscalingHere(settings.mode === "ai");
    window.dispatchEvent(new Event("l-mpv-settings-changed"));
    showOsd(settings.mode === "ai" ? upscalingSwitchText().turnedOn : dict.osd.upscaleOff, { icon: "sparkles" });
  } catch (error) {
    console.error("[Upscale] The switch failed:", error);
    showOsd(dict.osd.upscaleError(upscaleErrorMessage(error, dict)), { isError: true, durationMs: 7000 });
  } finally {
    busy = false;
  }
}
