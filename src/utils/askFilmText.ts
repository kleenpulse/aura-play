/** Wording for Ask the film, in both interface languages. */
import { getEffectiveLocale } from "../i18n";
import { failureWords } from "./subqText";

interface AskFilmText {
  name: string;
  /** What the right-click menu entry does, for the menu's settings. */
  menuHint: string;
  placeholder: string;
  ask: string;
  asking: string;
  cancel: string;
  close: string;
  /** What leaves the machine, said plainly: for the part watched, and for the whole film. */
  sends: string;
  sendsWhole: string;
  wholeLabel: string;
  /** Over the places an answer points to. */
  places: string;
  /** What the answer was made from; `clock` is the viewer's position then. */
  fromWatched: (clock: string) => string;
  fromWhole: string;
  /** A place's button, for screen readers. */
  jump: (clock: string) => string;
  back: (clock: string) => string;
  noFilm: string;
  noText: string;
  tooLittle: string;
  noQuestion: string;
  /** What went wrong, by the backend's code. */
  failed: (code: string) => string;
}

/** What only Ask the film can say; the rest is in `subqText.ts`. */
const FAILED_EN: Record<string, string> = {
  SubqNoKey: "Ask the film needs a SubQ key: add one below",
  SubqTooLong: "This film is too long for SubQ to read at once",
  SubqBadAnswer: "SubQ gave no answer that could be used, try asking another way",
};

const FAILED_RU: Record<string, string> = {
  SubqNoKey: "«Спросить фильм» нужен ключ SubQ: добавьте его ниже",
  SubqTooLong: "Этот фильм слишком длинный, чтобы SubQ прочёл его за раз",
  SubqBadAnswer: "SubQ не дал пригодного ответа, попробуйте спросить иначе",
};

const TEXT: Record<"en" | "ru", AskFilmText> = {
  en: {
    name: "Ask the film",
    menuHint: "Opens Ask the film: a question about the story, answered from the subtitles",
    placeholder: "Ask about the story so far",
    ask: "Ask",
    asking: "Reading the film…",
    cancel: "Cancel",
    close: "Close",
    sends:
      "When you ask, your question and the subtitle text of the part you have watched are sent to api.subq.ai. Nothing else is sent: no file name, no picture, no sound.",
    sendsWhole:
      "When you ask, your question and the subtitle text of the whole film are sent to api.subq.ai. Nothing else is sent: no file name, no picture, no sound. The answer may give away what you have not watched yet.",
    wholeLabel: "Read the whole film",
    places: "Where it is said",
    fromWatched: (clock) => `Answered from what you have watched, up to ${clock}`,
    fromWhole: "Answered from the whole film",
    jump: (clock) => `Go to ${clock}`,
    back: (clock) => `Back to ${clock}`,
    noFilm: "Open a film to ask about it",
    noText: "This film has no text subtitles for Ask the film to read",
    tooLittle: "Too little has been said so far to answer from",
    noQuestion: "Type a question first",
    failed: (code) => failureWords(code, FAILED_EN, "The question could not be answered"),
  },
  ru: {
    name: "Спросить фильм",
    menuHint: "Открывает «Спросить фильм»: вопрос о сюжете, ответ по субтитрам",
    placeholder: "Спросите о том, что уже было",
    ask: "Спросить",
    asking: "Читаю фильм…",
    cancel: "Отмена",
    close: "Закрыть",
    sends:
      "Когда вы спрашиваете, ваш вопрос и текст субтитров просмотренной части отправляются на api.subq.ai. Больше ничего не отправляется: ни имя файла, ни изображение, ни звук.",
    sendsWhole:
      "Когда вы спрашиваете, ваш вопрос и текст субтитров всего фильма отправляются на api.subq.ai. Больше ничего не отправляется: ни имя файла, ни изображение, ни звук. Ответ может раскрыть то, чего вы ещё не видели.",
    wholeLabel: "Читать весь фильм",
    places: "Где об этом говорят",
    fromWatched: (clock) => `Ответ по просмотренной части, до ${clock}`,
    fromWhole: "Ответ по всему фильму",
    jump: (clock) => `Перейти к ${clock}`,
    back: (clock) => `Назад к ${clock}`,
    noFilm: "Откройте фильм, чтобы спросить о нём",
    noText: "В этом фильме нет текстовых субтитров, которые можно прочесть",
    tooLittle: "Пока сказано слишком мало, чтобы ответить",
    noQuestion: "Сначала введите вопрос",
    failed: (code) => failureWords(code, FAILED_RU, "Не удалось ответить на вопрос"),
  },
};

export function askFilmText(): AskFilmText {
  return TEXT[getEffectiveLocale() === "ru" ? "ru" : "en"];
}
