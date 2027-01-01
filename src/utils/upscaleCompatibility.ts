import type { TranslationDict } from "../i18n/types";
import type { ModelFileItem, UpscaleSettings, UpscaleStatus } from "../components/upscale/types";

export function backendNeedsUpdate(status: UpscaleStatus | null, backend: string): boolean {
  return !!(backend === "TensorRT" ? status?.tensorrt_update_required : status?.directml_update_required);
}

export function backendReady(status: UpscaleStatus | null, backend: string): boolean {
  return !!(status?.aji_present && !status.player_update_required && !backendNeedsUpdate(status, backend)
    && (backend === "TensorRT" ? status.tensorrt_present : status.directml_present));
}

/**
 * Upscaling runs with a model that is in the folder: the chosen one, else the
 * starred one, else the first. A profile that never chose one points at a
 * built-in preset, whose model may be missing, and then nothing is upscaled.
 */
export function withUsableModel(settings: UpscaleSettings, models: ModelFileItem[], favorite: string): UpscaleSettings {
  if (settings.mode !== "ai") return settings;
  const usable = models.filter((model) => model.slot > 0);
  const named = (filename: string) => usable.find((model) => model.filename === filename);
  const model = named(settings.selected_model) ?? named(favorite) ?? usable[0];
  return model ? { ...settings, active_slot: model.slot, selected_model: model.filename } : settings;
}

export function upscaleErrorMessage(error: unknown, dict: TranslationDict): string {
  const text = String(error);
  const ui = dict.settings.upscaling;
  if (text.includes("UPSCALE_PLAYER_UPDATE")) return ui.playerUpdateRequired;
  if (text.includes("UPSCALE_RESTART_REQUIRED")) return ui.runtimeRestartRequired;
  if (text.includes("UPSCALE_RUNTIME_UPDATE")) return ui.runtimeUpdateRequired;
  if (text.includes("UPSCALE_MODEL_REBUILD")) return ui.trtRebuildRequired;
  if (/UPSCALE_(DOWNLOAD_MISMATCH|ARCHIVE_)/.test(text)) return ui.downloadMismatch;
  if (text.includes("UPSCALE_BUSY")) return ui.upscaleBusy;
  if (text.includes("UPSCALE_DOWNLOADS_DISABLED")) return ui.downloadsDisabled;
  if (text.includes("UPSCALE_NO_MODELS")) return ui.noModelsDesc;
  if (text.includes("UPSCALE_MODEL_MISSING")) return ui.modelMissing;
  if (text.includes("AI_FILTER_FAILED")) return ui.filterFailed;
  return text;
}
