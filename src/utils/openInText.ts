/** Wording for the "files opened from Windows" setting, in both interface languages. */
import { getEffectiveLocale } from "../i18n";
import type { OpenIn } from "./openIn";

export interface OpenInText {
  title: string;
  mode: Record<OpenIn, string>;
  hint: Record<OpenIn, string>;
  reset: string;
}

const TEXT: Record<"en" | "ru", OpenInText> = {
  en: {
    title: "Files opened from Windows",
    mode: {
      "when-busy": "New window if something is open",
      "same-window": "Always the same window",
      "always": "Always a new window",
    },
    hint: {
      "when-busy": "While a file is open, another one gets its own window. Another episode of the same show replaces the one that is on, and a file that is already open comes to the front.",
      "same-window": "A new file replaces the one that is open.",
      "always": "Every file you open, and every start of the app, gets its own window. Only another episode of a show that is on replaces it.",
    },
    reset: "Reset",
  },
  ru: {
    title: "Файлы, открытые из Windows",
    mode: {
      "when-busy": "Новое окно, если уже что-то открыто",
      "same-window": "Всегда в том же окне",
      "always": "Всегда в новом окне",
    },
    hint: {
      "when-busy": "Пока открыт один файл, другой получает своё окно. Другая серия того же сериала заменяет текущую, а уже открытый файл выходит на передний план.",
      "same-window": "Новый файл заменяет открытый.",
      "always": "Каждый открытый файл и каждый запуск плеера получают своё окно. Только другая серия открытого сериала заменяет текущую.",
    },
    reset: "Сбросить",
  },
};

export function openInText(): OpenInText {
  return TEXT[getEffectiveLocale() === "ru" ? "ru" : "en"];
}
