// One press turns upscaling on or off, by what this window is doing.
import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { stubInvoke } from "./tauri-stub";

type Call = { cmd: string; args?: any };
const calls: Call[] = [];
const models = [{ filename: "first.onnx", slot: 1 }, { filename: "second.onnx", slot: 2 }];
let answer: () => Promise<void> = async () => {};
stubInvoke(async (cmd: string, args?: any) => {
  calls.push({ cmd, args });
  if (cmd === "scan_onnx_models") return models;
  if (cmd === "apply_upscale_settings") await answer();
  return null;
});
const shown: { text: string; isError: boolean }[] = [];
const osd = await import("../src/hooks/useOsd");
mock.module("../src/hooks/useOsd", () => ({
  ...osd,
  showOsd: (text: string, options?: { isError?: boolean }) => shown.push({ text, isError: !!options?.isError }),
}));

const { isUpscalingHere, setUpscalingHere, toggleUpscaling } = await import("../src/utils/upscalingSwitch");
const { UPSCALING_SWITCH_TEXT } = await import("../src/utils/upscalingSwitchText");
const { UpscaleButton } = await import("../src/components/player/controls/UpscaleButton");

const MODE = "l-mpv-upscale-mode";
const globals = globalThis as { window?: unknown; localStorage?: unknown };
const had = { window: "window" in globals, localStorage: "localStorage" in globals };
const real = { window: globals.window, localStorage: globals.localStorage };
const stored = new Map<string, string>();

beforeAll(() => {
  globals.localStorage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
  };
  globals.window = { dispatchEvent: () => true };
});
afterAll(() => {
  if (had.window) globals.window = real.window;
  else delete globals.window;
  if (had.localStorage) globals.localStorage = real.localStorage;
  else delete globals.localStorage;
});
beforeEach(() => {
  stored.clear();
  stored.set("l-mpv-language", "en");
  stored.set("l-mpv-upscale-backend", "TensorRT");
  calls.length = shown.length = 0;
  answer = async () => {};
  setUpscalingHere(false);
});

const applied = () => calls.filter((call) => call.cmd === "apply_upscale_settings").map((call) => call.args.settings);

test("a first press takes a model from the folder, a second turns it off", async () => {
  await toggleUpscaling();
  expect(applied()[0]).toEqual({ mode: "ai", active_slot: 1, backend: "TensorRT", selected_model: "first.onnx" });
  expect([isUpscalingHere(), stored.get(MODE), stored.get("l-mpv-upscale-slot")]).toEqual([true, "ai", "1"]);
  await toggleUpscaling();
  expect(applied()[1].mode).toBe("off");
  expect([isUpscalingHere(), stored.get(MODE), stored.get("l-mpv-upscale-selected-model")]).toEqual([false, "off", "first.onnx"]);
});

test("the model used last comes back, and another window's choice does not mislead the switch", async () => {
  stored.set("l-mpv-upscale-selected-model", "second.onnx");
  stored.set(MODE, "ai");
  await toggleUpscaling();
  expect(applied()[0]).toMatchObject({ mode: "ai", selected_model: "second.onnx" });
  stored.set(MODE, "off");
  await toggleUpscaling();
  expect(applied()[1].mode).toBe("off");
});

test("a failure is said in words and changes nothing", async () => {
  answer = async () => { throw "UPSCALE_MODEL_MISSING:first.onnx"; };
  await toggleUpscaling();
  expect([isUpscalingHere(), stored.has(MODE)]).toEqual([false, false]);
  expect(shown).toHaveLength(1);
  expect(shown[0].isError).toBe(true);
  expect(shown[0].text).not.toContain("UPSCALE_");
});

test("a second press waits for the first", async () => {
  await Promise.all([toggleUpscaling(), toggleUpscaling()]);
  expect(applied()).toHaveLength(1);
});

test("the button is lit while this window upscales", () => {
  const drawn = () => renderToStaticMarkup(createElement(UpscaleButton));
  expect(drawn()).toContain('aria-pressed="false"');
  expect(drawn()).toContain(UPSCALING_SWITCH_TEXT.en.turnOn);
  setUpscalingHere(true);
  expect(drawn()).toContain('aria-pressed="true"');
  expect(drawn()).toContain("control-btn--active");
  expect(drawn()).toContain(UPSCALING_SWITCH_TEXT.en.turnOff);
});
