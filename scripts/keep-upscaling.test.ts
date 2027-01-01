// Upscaling stays as it was left between starts, unless the viewer turns that off.
import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

mock.module("../src/i18n", () => ({ getEffectiveLocale: () => "en" }));

const { keepsUpscaling, setKeepsUpscaling, startUpscaling } = await import("../src/utils/keepUpscaling");
const { KEEP_UPSCALING_TEXT } = await import("../src/utils/keepUpscalingText");
const { KeepUpscalingSetting } = await import("../src/components/settings/sections/KeepUpscalingSetting");

const MODE = "l-mpv-upscale-mode";
const globals = globalThis as { window?: unknown; localStorage?: unknown };
const had = { window: "window" in globals, localStorage: "localStorage" in globals };
const real = { window: globals.window, localStorage: globals.localStorage };
const stored = new Map<string, string>();
const events: string[] = [];

beforeAll(() => {
  globals.localStorage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
  };
  globals.window = { dispatchEvent: (event: Event) => events.push(event.type) > 0 };
});

afterAll(() => {
  if (had.window) globals.window = real.window;
  else delete globals.window;
  if (had.localStorage) globals.localStorage = real.localStorage;
  else delete globals.localStorage;
});

beforeEach(() => {
  stored.clear();
  events.length = 0;
});

test("a start leaves upscaling as it was", () => {
  startUpscaling();
  expect(stored.has(MODE)).toBe(false);
  for (const mode of ["ai", "off"]) {
    stored.set(MODE, mode);
    startUpscaling();
    expect(stored.get(MODE)).toBe(mode);
  }
});

test("with the switch off a start turns upscaling off", () => {
  stored.set(MODE, "ai");
  setKeepsUpscaling(false);
  expect(stored.get(MODE)).toBe("ai");
  expect(events).toEqual(["l-mpv-settings-changed"]);
  startUpscaling();
  expect(stored.get(MODE)).toBe("off");
  setKeepsUpscaling(true);
  expect(keepsUpscaling()).toBe(true);
});

test("the switch shows what is stored", () => {
  const drawn = () => renderToStaticMarkup(createElement(KeepUpscalingSetting));
  expect(drawn()).toContain(KEEP_UPSCALING_TEXT.en.title);
  expect(drawn()).toContain("checked");
  setKeepsUpscaling(false);
  expect(drawn()).not.toContain("checked");
});

test("nothing else turns upscaling off at a start", () => {
  const source = (file: string) => readFileSync(join(import.meta.dir, "..", "src", file), "utf8");
  expect(source("main.tsx")).toContain("startUpscaling();");
  expect(source("main.tsx")).not.toContain(MODE);
  // App.tsx only writes it for a key press, inside a `try` of the hotkey switch.
  const beforeHotkeys = source("App.tsx").split('case "upscaleStats"')[0];
  expect(beforeHotkeys).not.toContain(MODE);
});
