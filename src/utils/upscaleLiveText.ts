/**
 * Wording for what upscaling is doing, in both interface languages. A line
 * break makes the on-screen message wrap; in Settings it reads as a space.
 */
import { getEffectiveLocale } from "../i18n";
import type { FrameSize, UpscaleLive } from "./upscaleLive";

interface UpscaleLiveText {
  preparing: (film: string) => string;
  on: (film: string, result: string) => string;
  failed: string;
  unchanged: string;
  stopped: string;
  slow: (shown: number, wanted: number) => string;
}

const TEXT: Record<"en" | "ru", UpscaleLiveText> = {
  en: {
    preparing: (film) =>
      `Preparing upscaling for ${film}.\nThis happens once and takes a few minutes. The film plays as usual until then.`,
    on: (film, result) => `Upscaling is on: ${film} → ${result}`,
    failed:
      "Upscaling could not be prepared for this film, so it plays as usual.\nThe reason is in the newest .build.log file in models/onnx.",
    unchanged: "No upscaling model fits this film, so it plays as usual.",
    stopped: "Upscaling does not work for this film, so it plays as usual.\nIf other films fail too, restart the player.",
    slow: (shown, wanted) =>
      `This graphics card cannot keep up: about ${shown} of ${wanted} frames a second reach the screen.\nTurn upscaling off, or choose a lighter model.`,
  },
  ru: {
    preparing: (film) =>
      `Готовлю апскейлинг для ${film}.\nЭто нужно один раз и займёт несколько минут. До тех пор фильм идёт как обычно.`,
    on: (film, result) => `Апскейлинг работает: ${film} → ${result}`,
    failed:
      "Не удалось подготовить апскейлинг для этого фильма, он идёт как обычно.\nПричина — в самом новом файле .build.log в models/onnx.",
    unchanged: "Ни одна модель не подходит этому фильму, он идёт как обычно.",
    stopped: "С этим фильмом апскейлинг не работает, он идёт как обычно.\nЕсли не работает и с другими, перезапустите плеер.",
    slow: (shown, wanted) =>
      `Видеокарта не успевает: до экрана доходит около ${shown} из ${wanted} кадров в секунду.\nВыключите апскейлинг или выберите модель полегче.`,
  },
};

export function upscaleLiveText(): UpscaleLiveText {
  return TEXT[getEffectiveLocale() === "ru" ? "ru" : "en"];
}

export function sizeText(size: FrameSize | null): string {
  return size ? `${size[0]}×${size[1]}` : "";
}

/** One line on what upscaling is doing now, or null when it has nothing to say. */
export function upscaleLiveLine({ phase, film, result }: UpscaleLive): string | null {
  const text = upscaleLiveText();
  switch (phase) {
    case "preparing":
      return text.preparing(sizeText(film));
    case "on":
      return text.on(sizeText(film), sizeText(result));
    case "failed":
      return text.failed;
    case "unchanged":
      return text.unchanged;
    case "stopped":
      return text.stopped;
    default:
      return null;
  }
}
