/** Wording for Ghosts, in both interface languages. */
import { getEffectiveLocale } from "../i18n";
import type { GhostMark } from "./ghostTrace";
import { APP_NAME } from "./auraName";

interface GhostsText {
  name: string;
  /** What the right-click menu entry does, for the menu's settings. */
  menuHint: string;
  on: string;
  off: string;
  switchLabel: string;
  about: string;
  needsFile: string;
  inThisFilm: string;
  noneYet: string;
  you: string;
  youEarlier: string;
  guest: string;
  viewings: (count: number) => string;
  marks: (count: number) => string;
  shifted: (amount: string) => string;
  show: string;
  hide: string;
  remove: (who: string) => string;
  confirmRemove: (who: string) => string;
  add: string;
  save: string;
  yourName: string;
  fileKind: string;
  close: string;
  working: string;
  readingAudio: string;
  saved: string;
  nothingToSave: string;
  joined: (who: string) => string;
  joinedShifted: (who: string, amount: string) => string;
  notThisCopy: string;
  notAGhost: string;
  yourOwn: string;
  tooMany: string;
  failed: string;
  removed: (who: string) => string;
  /** What the viewer did at a mark, without the name. */
  did: (mark: GhostMark, amount: string) => string;
  hours: (count: number) => string;
  minutes: (count: number) => string;
  seconds: (count: number) => string;
}

/** Russian has three plural forms: 1 метка, 2 метки, 5 меток. */
function ruPlural(count: number, one: string, few: string, many: string): string {
  const tens = count % 100;
  const units = count % 10;
  if (tens >= 11 && tens <= 14) return many;
  if (units === 1) return one;
  if (units >= 2 && units <= 4) return few;
  return many;
}

const TEXT: Record<"en" | "ru", GhostsText> = {
  en: {
    name: "Ghosts",
    menuHint: "Open the Ghosts panel: how this film was watched before",
    on: "Ghosts: on",
    off: "Ghosts: off",
    switchLabel: "Remember how films are watched",
    about:
      `${APP_NAME} keeps where a film was paused, rewound and left, and shows those places the next time. It stays on this computer unless you save a ghost file.`,
    needsFile: "Ghosts work with files on this computer.",
    inThisFilm: "In this film",
    noneYet: "No ghosts here yet. Yours appears after this viewing.",
    you: "You",
    youEarlier: "You, earlier",
    guest: "Guest",
    viewings: (count) => (count === 1 ? "1 viewing" : `${count} viewings`),
    marks: (count) => (count === 1 ? "1 mark" : `${count} marks`),
    shifted: (amount) => `shifted ${amount}`,
    show: "Show",
    hide: "Hide",
    remove: (who) => `Remove ${who}`,
    confirmRemove: (who) => `Press again to remove ${who}`,
    add: "Add a ghost from a file",
    save: "Save mine to a file",
    yourName: "Your name, for the file",
    fileKind: `${APP_NAME} ghost`,
    close: "Close",
    working: "Working",
    readingAudio: "Ghosts: reading the audio to line the copies up",
    saved: "Ghost saved",
    nothingToSave: "Ghosts: nothing to save yet, watch a little first",
    joined: (who) => `${who} joined as a ghost`,
    joinedShifted: (who, amount) => `${who} joined as a ghost, shifted ${amount}`,
    notThisCopy: "This ghost does not line up with this copy of the film",
    notAGhost: "This is not a ghost file",
    yourOwn: "This ghost is your own, and it is already here",
    tooMany: "This film already has as many ghosts as it can hold",
    failed: "Ghosts: that did not work",
    removed: (who) => `${who} removed`,
    did: (mark, amount) => {
      if (mark.kind === "pause") return `paused here for ${amount}`;
      if (mark.kind === "twice") return `watched the next ${amount} twice`;
      if (mark.kind === "back") return `went back ${amount} from here`;
      if (mark.kind === "skip") return `skipped ${amount} from here`;
      return "stopped here";
    },
    hours: (count) => `${count} h`,
    minutes: (count) => `${count} min`,
    seconds: (count) => `${count} s`,
  },
  ru: {
    name: "Призраки",
    menuHint: "Открыть панель Призраков: как этот фильм смотрели раньше",
    on: "Призраки: включены",
    off: "Призраки: выключены",
    switchLabel: "Запоминать, как смотрят фильмы",
    about:
      `${APP_NAME} запоминает, где фильм ставили на паузу, перематывали и где остановились, и показывает эти места в следующий раз. Данные остаются на этом компьютере, пока вы сами не сохраните файл призрака.`,
    needsFile: "Призраки работают с файлами на этом компьютере.",
    inThisFilm: "В этом фильме",
    noneYet: "Здесь пока нет призраков. Ваш появится после этого просмотра.",
    you: "Вы",
    youEarlier: "Вы, раньше",
    guest: "Гость",
    viewings: (count) => `${count} ${ruPlural(count, "просмотр", "просмотра", "просмотров")}`,
    marks: (count) => `${count} ${ruPlural(count, "метка", "метки", "меток")}`,
    shifted: (amount) => `сдвиг ${amount}`,
    show: "Показать",
    hide: "Скрыть",
    remove: (who) => `Удалить: ${who}`,
    confirmRemove: (who) => `Нажмите ещё раз, чтобы удалить: ${who}`,
    add: "Добавить призрака из файла",
    save: "Сохранить моего в файл",
    yourName: "Ваше имя, для файла",
    fileKind: `Призрак ${APP_NAME}`,
    close: "Закрыть",
    working: "Выполняется",
    readingAudio: "Призраки: анализ звука, чтобы совместить копии",
    saved: "Призрак сохранён",
    nothingToSave: "Призраки: сохранять пока нечего, посмотрите немного",
    joined: (who) => `${who}: призрак добавлен`,
    joinedShifted: (who, amount) => `${who}: призрак добавлен, сдвиг ${amount}`,
    notThisCopy: "Этот призрак не совпадает с этой копией фильма",
    notAGhost: "Это не файл призрака",
    yourOwn: "Это ваш собственный призрак, он уже здесь",
    tooMany: "У этого фильма уже максимум призраков",
    failed: "Призраки: не получилось",
    removed: (who) => `${who}: удалено`,
    did: (mark, amount) => {
      if (mark.kind === "pause") return `пауза здесь на ${amount}`;
      if (mark.kind === "twice") return `следующие ${amount} просмотрены дважды`;
      if (mark.kind === "back") return `возврат отсюда на ${amount} назад`;
      if (mark.kind === "skip") return `отсюда пропущено ${amount}`;
      return "просмотр остановлен здесь";
    },
    hours: (count) => `${count} ч`,
    minutes: (count) => `${count} мин`,
    seconds: (count) => `${count} с`,
  },
};

export function ghostsText(): GhostsText {
  return TEXT[getEffectiveLocale() === "ru" ? "ru" : "en"];
}

/** A length of time in words: "45 s", "12 min", "1 h 20 min". */
export function formatGhostAmount(seconds: number): string {
  const text = ghostsText();
  const whole = Math.max(0, Math.round(seconds));
  if (whole < 60) return text.seconds(whole);
  const minutes = Math.round(whole / 60);
  if (minutes < 60) return text.minutes(minutes);
  const rest = minutes % 60;
  const hours = text.hours(Math.floor(minutes / 60));
  return rest === 0 ? hours : `${hours} ${text.minutes(rest)}`;
}

/** The day a viewing began: "28 Nov", with the year when it is not this one. */
export function formatGhostDate(started: number): string {
  const date = new Date(started);
  if (!Number.isFinite(date.getTime()) || started <= 0) return "";
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(getEffectiveLocale() === "ru" ? "ru-RU" : "en-GB", {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

/** The line shown when playback reaches a mark: "Mira, 28 Nov: paused here for 2 min". */
export function formatGhostNote(mark: GhostMark, who: string | null): string {
  const text = ghostsText();
  const date = formatGhostDate(mark.started);
  const name = who ?? text.you;
  return `${date ? `${name}, ${date}` : name}: ${text.did(mark, formatGhostAmount(mark.amount))}`;
}
