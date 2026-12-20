/**
 * Wording shared by the features that ask the SubQ model (Previously, Ask the
 * film): the key and what the service may answer with instead of an answer.
 */
import { getEffectiveLocale } from "../i18n";

interface SubqText {
  keySection: string;
  keyPlaceholder: string;
  keySave: string;
  keyRemove: string;
  keySaved: string;
  keyFromEnv: string;
  keyNone: string;
  keyInvalid: string;
  keyStoreFailed: string;
  /** What went wrong at the service, by the backend's code. */
  failures: Record<string, string>;
}

const TEXT: Record<"en" | "ru", SubqText> = {
  en: {
    keySection: "SubQ key",
    keyPlaceholder: "Paste your key",
    keySave: "Save",
    keyRemove: "Remove the key",
    keySaved: "A key is saved in the Windows credential store",
    keyFromEnv: "Using the key from AURA_SUBQ_API_KEY",
    keyNone: "Keys are made at console.subq.ai",
    keyInvalid: "That does not look like a key",
    keyStoreFailed: "The key could not be saved",
    failures: {
      SubqKeyRejected: "SubQ did not accept the key",
      SubqNoCredits: "The SubQ account is out of credits",
      SubqBusy: "SubQ is busy, try again in a minute",
      SubqUnreachable: "Could not reach SubQ",
      SubqUnavailable: "SubQ had a problem answering, try again",
      LANGUAGE_MODEL_OFF: "Asking SubQ is switched off in this build",
    },
  },
  ru: {
    keySection: "Ключ SubQ",
    keyPlaceholder: "Вставьте ключ",
    keySave: "Сохранить",
    keyRemove: "Удалить ключ",
    keySaved: "Ключ сохранён в хранилище учётных данных Windows",
    keyFromEnv: "Используется ключ из AURA_SUBQ_API_KEY",
    keyNone: "Ключи создаются на console.subq.ai",
    keyInvalid: "Это не похоже на ключ",
    keyStoreFailed: "Не удалось сохранить ключ",
    failures: {
      SubqKeyRejected: "SubQ не принял ключ",
      SubqNoCredits: "На счёте SubQ закончились кредиты",
      SubqBusy: "SubQ занят, попробуйте через минуту",
      SubqUnreachable: "Не удалось связаться с SubQ",
      SubqUnavailable: "SubQ не смог ответить, попробуйте ещё раз",
      LANGUAGE_MODEL_OFF: "Обращение к SubQ отключено в этой сборке",
    },
  },
};

export function subqText(): SubqText {
  return TEXT[getEffectiveLocale() === "ru" ? "ru" : "en"];
}

/**
 * Words for a backend code: a feature's own (`mine`) first, then the shared
 * ones, then `fallback`. The code itself is never shown.
 */
export function failureWords(code: string, mine: Record<string, string>, fallback: string): string {
  const tables = [mine, subqText().failures];
  for (const table of tables) {
    const known = Object.keys(table).find((key) => code.includes(key));
    if (known) return table[known];
  }
  return fallback;
}
