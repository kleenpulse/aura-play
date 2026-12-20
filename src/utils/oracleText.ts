/** Wording for The Oracle, in both interface languages. */
import { getEffectiveLocale } from "../i18n";

interface OracleText {
  name: string;
  on: string;
  off: string;
  /** Shown over the picture while a stretch of flashing is softened. */
  softened: string;
  /** Said once per film when a part of it could not be read. */
  unchecked: string;
  /** What the menu's configurator says the entry does. */
  menuHint: string;
}

const TEXT: Record<"en" | "ru", OracleText> = {
  en: {
    name: "The Oracle",
    on: "The Oracle: on, flashing is softened",
    off: "The Oracle: off",
    softened: "Flashing softened",
    unchecked: "The Oracle could not check a part of this film",
    menuHint: "Looks ahead in the film and softens stretches of rapid flashing",
  },
  ru: {
    name: "Оракул",
    on: "Оракул: вкл, вспышки смягчаются",
    off: "Оракул: выкл",
    softened: "Вспышки смягчены",
    unchecked: "Оракул не смог проверить часть этого фильма",
    menuHint: "Смотрит фильм наперёд и смягчает участки с частыми вспышками",
  },
};

export function oracleText(): OracleText {
  return TEXT[getEffectiveLocale() === "ru" ? "ru" : "en"];
}
