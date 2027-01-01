/** Wording for the switch that shows the two tabs of the Videos page, in both interface languages. */
import { getEffectiveLocale } from "../i18n";

interface VideoTabsText {
  title: string;
  desc: string;
}

const TEXT: Record<"en" | "ru", VideoTabsText> = {
  en: {
    title: "Folders and All videos tabs",
    desc: "Shows these two tabs at the top of the Videos page. All videos lists every video, also the ones inside folders. When this is off, the page always shows folders and single videos together.",
  },
  ru: {
    title: "Вкладки «Папки» и «Все видео»",
    desc: "Показывает эти две вкладки вверху страницы «Видео». «Все видео» — это все видео одним списком, в том числе из папок. Если настройка выключена, страница всегда показывает папки и отдельные видео вместе.",
  },
};

export function videoTabsText(): VideoTabsText {
  return TEXT[getEffectiveLocale() === "ru" ? "ru" : "en"];
}

export const VIDEO_TABS_TEXT = TEXT;
