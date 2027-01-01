/** Wording for the switch that remembers upscaling between starts, in both interface languages. */
import { getEffectiveLocale } from "../i18n";

interface KeepUpscalingText {
  title: string;
  desc: string;
}

const TEXT: Record<"en" | "ru", KeepUpscalingText> = {
  en: {
    title: "Remember between starts",
    desc: "Upscaling stays on or off as you left it. When this is off, every new window starts without upscaling.",
  },
  ru: {
    title: "Запоминать между запусками",
    desc: "Апскейлинг остаётся включённым или выключенным, как вы его оставили. Если настройка выключена, каждое новое окно начинает без апскейлинга.",
  },
};

export function keepUpscalingText(): KeepUpscalingText {
  return TEXT[getEffectiveLocale() === "ru" ? "ru" : "en"];
}

export const KEEP_UPSCALING_TEXT = TEXT;
