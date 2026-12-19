/**
 * Aura: words upstream shows in Russian whatever the interface language is.
 *
 * Most of upstream's wording goes through its dictionary. A few strings were
 * written straight into a component, or come from a table whose labels are
 * Russian only. They are given both languages here, so upstream's locale
 * files and their types stay untouched.
 */
import { getEffectiveLocale } from "../i18n";
import type { TranslationDict } from "../i18n/types";
import type { TimeFormatMode } from "./timeFormatUtils";

export interface StrayText {
  /** The button that empties the timeline heatmap's disk cache. */
  clearCache: string;
  /** The reset button beside the heatmap's palette. */
  resetPalette: string;
}

const TEXT: Record<"en" | "ru", StrayText> = {
  en: {
    clearCache: "Clear cache",
    resetPalette: "Reset the spectrum palette",
  },
  ru: {
    clearCache: "Очистить кэш",
    resetPalette: "Сбросить палитру спектра",
  },
};

export function strayText(): StrayText {
  return TEXT[getEffectiveLocale() === "ru" ? "ru" : "en"];
}

export const STRAY_TEXT = TEXT;

/**
 * A time format's name in the interface language. The format table's own
 * labels are Russian; the right-click menu already names the formats through
 * the dictionary, and the message shown when the format is switched uses the
 * same names.
 */
export function timeFormatName(dict: TranslationDict, format: TimeFormatMode, fallback?: string): string {
  const names: Record<TimeFormatMode, string> = {
    elapsed_total: dict.settings.cmenuUI.fmtElapsedTotal,
    elapsed_remaining: dict.settings.cmenuUI.fmtElapsedRemaining,
    remaining_only: dict.settings.cmenuUI.fmtRemainingOnly,
    finish_time: dict.settings.cmenuUI.fmtFinishTime,
  };
  return names[format] || fallback || format;
}
