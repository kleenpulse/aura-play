/** Wording for Previously, in both interface languages. */
import { getEffectiveLocale } from "../i18n";
import { APP_NAME } from "./auraName";
import { awayAmount } from "./previouslyPlan";
import { failureWords } from "./subqText";

interface PreviouslyText {
  name: string;
  /** What the right-click menu entry does, for the menu's settings. */
  menuHint: string;
  on: string;
  off: string;
  switchLabel: string;
  about: string;
  /** What leaves the machine, said plainly. */
  sends: string;
  recapNow: string;
  close: string;
  /** The offer to a viewer who comes back; `awaySec` is how long they were gone. */
  offer: (awaySec: number) => string;
  offerGo: string;
  reading: string;
  cancel: string;
  /** The small label over the film while a recap plays. */
  label: string;
  skip: string;
  /** Which clip is playing, for screen readers. */
  step: (index: number, count: number) => string;
  back: string;
  isOff: string;
  tooEarly: string;
  noText: string;
  tooLittle: string;
  /** What went wrong, by the backend's code. */
  failed: (code: string) => string;
}

/** Russian has three plural forms: 1 день, 2 дня, 5 дней. */
function ruPlural(count: number, one: string, few: string, many: string): string {
  const tens = count % 100;
  const units = count % 10;
  if (tens >= 11 && tens <= 14) return many;
  if (units === 1) return one;
  if (units >= 2 && units <= 4) return few;
  return many;
}

function awayEn(awaySec: number): string {
  const { unit, count } = awayAmount(awaySec);
  if (unit === "days") return `${count} days`;
  return count === 1 ? "an hour" : `${count} hours`;
}

function awayRu(awaySec: number): string {
  const { unit, count } = awayAmount(awaySec);
  if (unit === "days") return `${count} ${ruPlural(count, "день", "дня", "дней")}`;
  return `${count} ${ruPlural(count, "час", "часа", "часов")}`;
}

/** What only Previously can say; the rest is in `subqText.ts`. */
const FAILED_EN: Record<string, string> = {
  SubqNoKey: "Previously needs a SubQ key: add one in its panel",
  SubqTooLong: "This part of the film is too long for SubQ to read at once",
  SubqBadAnswer: "No recap could be made of this part",
};

const FAILED_RU: Record<string, string> = {
  SubqNoKey: "«Ранее» нужен ключ SubQ: добавьте его в панели",
  SubqTooLong: "Эта часть фильма слишком длинна, чтобы SubQ прочёл её за раз",
  SubqBadAnswer: "Для этой части не удалось составить пересказ",
};

const TEXT: Record<"en" | "ru", PreviouslyText> = {
  en: {
    name: "Previously",
    menuHint: "Opens the Previously panel: a recap of the story so far when you come back to a film",
    on: "Previously: on",
    off: "Previously: off",
    switchLabel: "Recap when I come back",
    about: `When you come back to a film after a break, ${APP_NAME} offers a short recap: a few moments of the part you watched, picked by the SubQ model from the subtitles.`,
    sends:
      "To pick them, the subtitle text of the part you watched is sent to api.subq.ai when you ask for a recap. Nothing else is sent: no file name, no picture, no sound.",
    recapNow: "Recap the story so far",
    close: "Close",
    offer: (awaySec) => `Away for ${awayEn(awaySec)}. Recap the story so far?`,
    offerGo: "Recap",
    reading: "Reading the story so far…",
    cancel: "Cancel",
    label: "Previously",
    skip: "Skip",
    step: (index, count) => `Moment ${index} of ${count}`,
    back: "Back to where you left off",
    isOff: "Previously is off: switch it on in the right-click menu",
    tooEarly: "Too early for a recap: nothing much has happened yet",
    noText: "This film has no text subtitles for Previously to read",
    tooLittle: "Too little has been said so far to recap",
    failed: (code) => failureWords(code, FAILED_EN, "The recap could not be made"),
  },
  ru: {
    name: "Ранее",
    menuHint: "Открывает панель «Ранее»: пересказ сюжета, когда вы возвращаетесь к фильму",
    on: "Ранее: вкл",
    off: "Ранее: выкл",
    switchLabel: "Пересказ при возвращении",
    about: `Когда вы возвращаетесь к фильму после перерыва, ${APP_NAME} предлагает короткий пересказ: несколько моментов из просмотренной части, выбранных моделью SubQ по субтитрам.`,
    sends:
      "Чтобы выбрать их, текст субтитров просмотренной части отправляется на api.subq.ai, когда вы просите пересказ. Больше ничего не отправляется: ни имя файла, ни изображение, ни звук.",
    recapNow: "Пересказать сюжет",
    close: "Закрыть",
    offer: (awaySec) => `Вас не было ${awayRu(awaySec)}. Напомнить сюжет?`,
    offerGo: "Напомнить",
    reading: "Читаю, что было раньше…",
    cancel: "Отмена",
    label: "Ранее",
    skip: "Пропустить",
    step: (index, count) => `Момент ${index} из ${count}`,
    back: "Вы там, где остановились",
    isOff: "«Ранее» выключено: включите его в меню правой кнопки",
    tooEarly: "Для пересказа рано: пока мало что произошло",
    noText: "В этом фильме нет текстовых субтитров, которые «Ранее» могло бы прочесть",
    tooLittle: "Пока сказано слишком мало для пересказа",
    failed: (code) => failureWords(code, FAILED_RU, "Не удалось составить пересказ"),
  },
};

export function previouslyText(): PreviouslyText {
  return TEXT[getEffectiveLocale() === "ru" ? "ru" : "en"];
}
