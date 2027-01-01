/** Wording for the upscaling button in the control bar, in both interface languages. */
import { getEffectiveLocale } from "../i18n";

interface UpscalingSwitchText {
  name: string;
  turnOn: string;
  turnOff: string;
  turnedOn: string;
}

const TEXT: Record<"en" | "ru", UpscalingSwitchText> = {
  en: {
    name: "AI upscaling",
    turnOn: "Turn on AI upscaling",
    turnOff: "Turn off AI upscaling",
    turnedOn: "AI upscaling: On",
  },
  ru: {
    name: "AI-апскейлинг",
    turnOn: "Включить AI-апскейлинг",
    turnOff: "Выключить AI-апскейлинг",
    turnedOn: "AI-апскейлинг: Включен",
  },
};

export function upscalingSwitchText(): UpscalingSwitchText {
  return TEXT[getEffectiveLocale() === "ru" ? "ru" : "en"];
}

export const UPSCALING_SWITCH_TEXT = TEXT;
