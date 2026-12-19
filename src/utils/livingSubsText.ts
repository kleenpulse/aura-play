/** Wording for Living subtitles, in both interface languages. */
import { getEffectiveLocale } from "../i18n";

interface LivingSubsText {
  name: string;
  on: string;
  off: string;
  /** No subtitle track is chosen yet. */
  needsTrack: string;
  reading: string;
  /** Picture-based subtitles and other tracks with no text. */
  noText: string;
  /** Tracks that place or animate their own lines. */
  ownLayout: string;
}

const TEXT: Record<"en" | "ru", LivingSubsText> = {
  en: {
    name: "Living subtitles",
    on: "Living subtitles: on",
    off: "Living subtitles: off",
    needsTrack: "Living subtitles: choose a subtitle track",
    reading: "Living subtitles: reading the track",
    noText: "Living subtitles: this track has no text, shown as usual",
    ownLayout: "Living subtitles: this track places its own lines, shown as usual",
  },
  ru: {
    name: "Живые субтитры",
    on: "Живые субтитры: вкл",
    off: "Живые субтитры: выкл",
    needsTrack: "Живые субтитры: выберите дорожку субтитров",
    reading: "Живые субтитры: читаю дорожку",
    noText: "Живые субтитры: в дорожке нет текста, показана как обычно",
    ownLayout: "Живые субтитры: дорожка сама размещает строки, показана как обычно",
  },
};

export function livingSubsText(): LivingSubsText {
  return TEXT[getEffectiveLocale() === "ru" ? "ru" : "en"];
}
