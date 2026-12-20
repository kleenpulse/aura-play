/** Wording for what "previous" does, in both interface languages. */
import { getEffectiveLocale } from "../i18n";

interface PreviousRestartText {
  /** The setting's name and what it does. */
  title: string;
  desc: string;
  /** Beside the field that holds the share. */
  amount: string;
  /** Shown on screen when "previous" started the film again. */
  restarted: string;
}

const TEXT: Record<"en" | "ru", PreviousRestartText> = {
  en: {
    title: "Previous starts the film again first",
    desc: "Once the share below has played, Previous starts the film or song again. A second press goes to the previous file, and quick presses after that keep going back. The shortcut does the same. When this is off, Previous always goes to the previous file.",
    amount: "Start again once this much has played",
    restarted: "From the start",
  },
  ru: {
    title: "«Предыдущий файл» сначала запускает заново",
    desc: "Когда проиграна указанная ниже доля, «Предыдущий файл» запускает фильм или песню заново. Второе нажатие открывает предыдущий файл, а быстрые нажатия следом идут дальше назад. Горячая клавиша работает так же. Если настройка выключена, всегда открывается предыдущий файл.",
    amount: "Запускать заново, когда проиграно",
    restarted: "С начала",
  },
};

export function previousRestartText(): PreviousRestartText {
  return TEXT[getEffectiveLocale() === "ru" ? "ru" : "en"];
}
