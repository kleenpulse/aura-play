/** Wording for the up-next rail, in both interface languages. */
import { getEffectiveLocale } from "../i18n";
import { leftParts } from "./upNextRail";

export interface UpNextRailText {
  name: string;
  hide: string;
  close: string;
  play: (title: string) => string;
  playing: (title: string) => string;
  watched: string;
  /** "8s left", "27m left", "1h 22m left". */
  left: (seconds: number) => string;
}

const TEXT: Record<"en" | "ru", UpNextRailText> = {
  en: {
    name: "Up next",
    hide: "Hide up next",
    close: "Close up next",
    play: (title) => `Play ${title}`,
    playing: (title) => `Playing: ${title}`,
    watched: "Watched",
    left: (seconds) => {
      const part = leftParts(seconds);
      if (!part.hours && !part.minutes) return `${part.seconds}s left`;
      if (!part.hours) return `${part.minutes}m left`;
      return part.minutes ? `${part.hours}h ${part.minutes}m left` : `${part.hours}h left`;
    },
  },
  ru: {
    name: "Далее",
    hide: "Скрыть «Далее»",
    close: "Закрыть «Далее»",
    play: (title) => `Включить «${title}»`,
    playing: (title) => `Сейчас играет: «${title}»`,
    watched: "Просмотрено",
    left: (seconds) => {
      const part = leftParts(seconds);
      if (!part.hours && !part.minutes) return `Осталось ${part.seconds} с`;
      if (!part.hours) return `Осталось ${part.minutes} мин`;
      return part.minutes ? `Осталось ${part.hours} ч ${part.minutes} мин` : `Осталось ${part.hours} ч`;
    },
  },
};

export function upNextRailText(): UpNextRailText {
  return TEXT[getEffectiveLocale() === "ru" ? "ru" : "en"];
}

export const UP_NEXT_RAIL_TEXT = TEXT;
