// What upscaling tells the user: only what the picture cannot, and never twice.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { lostShare, newsOf, UNTOUCHED_LOOKS, UPSCALE_IDLE, withVerdict, type UpscaleLive } from "../src/utils/upscaleLive";
import { upscaleLiveLine, upscaleLiveText } from "../src/utils/upscaleLiveText";
import { withUsableModel } from "../src/utils/upscaleCompatibility";
import type { ModelFileItem, UpscaleSettings } from "../src/components/upscale/types";

const state = (phase: UpscaleLive["phase"], more: Partial<UpscaleLive> = {}): UpscaleLive => ({
  phase,
  film: phase === "off" ? null : [1920, 800],
  result: phase === "on" ? [2560, 1064] : null,
  wanted_fps: 25,
  dropped: 0,
  untouched: false,
  ...more,
});

describe("news", () => {
  test("a first play is announced once, and again when it is ready", () => {
    expect(newsOf(UPSCALE_IDLE, state("preparing"))).toBe("preparing");
    expect(newsOf(state("preparing"), state("preparing"))).toBeNull();
    expect(newsOf(state("preparing"), state("on"))).toBe("ready");
    expect(newsOf(state("on"), state("on"))).toBeNull();
  });

  test("a film whose engine is ready starts without a word", () => {
    expect(newsOf(UPSCALE_IDLE, state("on"))).toBeNull();
    expect(newsOf(state("on"), UPSCALE_IDLE)).toBeNull();
    expect(newsOf(state("preparing", { film: [1280, 720] }), state("on"))).toBeNull();
  });

  test("a film that stays as it is gets named", () => {
    expect(newsOf(state("preparing"), state("failed"))).toBe("failed");
    expect(newsOf(UPSCALE_IDLE, state("unchanged"))).toBe("unchanged");
    expect(newsOf(state("preparing"), state("preparing", { film: [1280, 720] }))).toBe("preparing");
  });
});

describe("a filter that failed", () => {
  const silent = state("off", { untouched: true });

  test("is named after enough untouched looks, not before", () => {
    const wasOn = state("on", { untouched: true });
    expect(withVerdict(silent, UNTOUCHED_LOOKS - 1).phase).toBe("off");
    expect(withVerdict(wasOn, UNTOUCHED_LOOKS - 1).phase).toBe("on");
    expect(withVerdict(silent, UNTOUCHED_LOOKS).phase).toBe("stopped");
    expect(withVerdict(wasOn, UNTOUCHED_LOOKS)).toMatchObject({ phase: "stopped", result: null });
  });

  test("is told once, on a film that never worked and on one that did", () => {
    const stopped = withVerdict(silent, UNTOUCHED_LOOKS);
    expect(newsOf(silent, stopped)).toBe("stopped");
    expect(newsOf(state("on", { untouched: true }), state("stopped"))).toBe("stopped");
    expect(newsOf(stopped, stopped)).toBeNull();
  });
});

describe("lost frames", () => {
  test("counts what never reached the screen", () => {
    // Full size on a mobile RTX card: 225 of 300 frames in 12 seconds.
    expect(lostShare(state("on"), state("on", { dropped: 225 }), 12)).toBeCloseTo(0.75);
    expect(lostShare(state("on", { dropped: 9 }), state("on", { dropped: 9 }), 5)).toBe(0);
  });

  test("says nothing when it cannot tell", () => {
    const paused = state("on", { wanted_fps: 0 });
    expect(lostShare(state("on"), paused, 5)).toBeNull();
    expect(lostShare(paused, state("on", { dropped: 50 }), 5)).toBeNull();
    expect(lostShare(state("on"), state("on", { wanted_fps: 50, dropped: 50 }), 5)).toBeNull();
    expect(lostShare(state("preparing"), state("on", { dropped: 50 }), 5)).toBeNull();
    expect(lostShare(state("on", { dropped: 50 }), state("on"), 5), "another film counts from zero").toBeNull();
  });
});

test("a long message has a line break, without one the screen cuts it off", () => {
  const text = upscaleLiveText();
  for (const message of [text.preparing("1920×800"), text.failed, text.unchanged, text.stopped, text.slow(7, 25)]) {
    expect(message.length <= 60 || message.includes("\n"), message).toBe(true);
  }
});

describe("the line in Settings", () => {
  test("names both sizes, and stays empty while there is no film", () => {
    expect(upscaleLiveLine(state("on"))).toContain("1920×800 → 2560×1064");
    expect(upscaleLiveLine(state("preparing"))).toContain("1920×800");
    expect(upscaleLiveLine(UPSCALE_IDLE)).toBeNull();
    expect(upscaleLiveLine(state("failed"))).toBeTruthy();
    expect(upscaleLiveLine(state("unchanged"))).toBeTruthy();
    expect(upscaleLiveLine(state("stopped"))).toBeTruthy();
  });
});

describe("the model that runs", () => {
  const model = (filename: string, slot: number) => ({ filename, slot }) as ModelFileItem;
  const models = [model("a.onnx", 1), model("b.onnx", 2), model("tenth.onnx", 0)];
  const fresh: UpscaleSettings = { mode: "ai", active_slot: 1001, backend: "TensorRT", selected_model: "" };

  test("a fresh profile takes the starred model, else the first", () => {
    expect(withUsableModel(fresh, models, "b.onnx")).toMatchObject({ active_slot: 2, selected_model: "b.onnx" });
    expect(withUsableModel(fresh, models, "")).toMatchObject({ active_slot: 1, selected_model: "a.onnx" });
    expect(withUsableModel(fresh, models, "tenth.onnx"), "no slot is left for it").toMatchObject({ active_slot: 1 });
  });

  test("a chosen model stays chosen, at the place it has now", () => {
    const chosen = { ...fresh, active_slot: 1, selected_model: "b.onnx" };
    expect(withUsableModel(chosen, models, "a.onnx")).toMatchObject({ active_slot: 2, selected_model: "b.onnx" });
    expect(withUsableModel({ ...chosen, selected_model: "gone.onnx" }, models, "")).toMatchObject({ active_slot: 1, selected_model: "a.onnx" });
  });

  test("switching off and an empty folder change nothing", () => {
    expect(withUsableModel({ ...fresh, mode: "off" }, models, "b.onnx")).toEqual({ ...fresh, mode: "off" });
    expect(withUsableModel(fresh, [], "b.onnx")).toEqual(fresh);
  });
});

test("the page and the backend use the same names", () => {
  const rust = readFileSync(join(import.meta.dir, "../src-tauri/src/upscale/live_state.rs"), "utf8");
  const hook = readFileSync(join(import.meta.dir, "../src/hooks/useUpscaleLive.ts"), "utf8");
  const event = /CHANGED_EVENT: &str = "([^"]+)"/.exec(rust)?.[1];
  expect(hook).toContain(`"${event}"`);
  const phases = [...(/enum Phase \{([\s\S]*?)\n\}/.exec(rust)?.[1] ?? "").matchAll(/^ {4}(\w+),/gm)].map(([, name]) => name.toLowerCase());
  expect(phases.sort()).toEqual(["failed", "off", "on", "preparing", "unchanged"]);
  const fields = [...(/struct LiveState \{([\s\S]*?)\n\}/.exec(rust)?.[1] ?? "").matchAll(/^ {4}pub (\w+):/gm)].map(([, name]) => name);
  expect(fields.sort()).toEqual(Object.keys(UPSCALE_IDLE).sort());
  const lib = readFileSync(join(import.meta.dir, "../src-tauri/src/lib.rs"), "utf8");
  expect(lib).toContain("upscale::get_upscale_live_state,");
});

test("no error of the upscaling backend speaks Russian to the page", () => {
  const folder = join(import.meta.dir, "../src-tauri/src/upscale");
  for (const file of readdirSync(folder)) {
    const rust = readFileSync(join(folder, file), "utf8");
    const errors = rust.split("\n").filter((line) => /map_err|Err\(|ok_or/.test(line) && /[а-яё]/i.test(line.replace(/\/\/.*$/, "")));
    expect(errors, file).toEqual([]);
  }
});
