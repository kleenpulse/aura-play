// Float mode's store: what it asks of Rust, what it believes afterwards, and
// the attribute the styles follow.
import { beforeEach, describe, expect, mock, test } from "bun:test";

const calls: { command: string; args: unknown }[] = [];
let answer: (command: string, args: { active?: boolean }) => unknown = (_command, args) => args.active;

mock.module("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args: { active?: boolean }) => {
    calls.push({ command, args });
    return answer(command, args);
  },
}));
mock.module("../src/i18n", () => ({ getEffectiveLocale: () => "en" }));

const attributes = new Set<string>();
(globalThis as { document?: unknown }).document = {
  documentElement: {
    toggleAttribute: (name: string, on: boolean) => (on ? attributes.add(name) : attributes.delete(name)),
  },
};

const { enterFloat, exitFloat, floatAspect, isFloatMode, refitFloat } = await import("../src/utils/floatMode");

beforeEach(async () => {
  answer = (_command, args) => args.active;
  await exitFloat();
  calls.length = 0;
});

describe("float mode", () => {
  test("entering floats the window in the film's shape; leaving puts it back", async () => {
    expect(await enterFloat(2.39)).toBe(true);
    expect(calls).toEqual([{ command: "set_float_mode", args: { active: true, aspect: 2.39 } }]);
    expect(isFloatMode()).toBe(true);
    expect(attributes.has("data-float")).toBe(true);

    await exitFloat();
    expect(calls.at(-1)).toEqual({ command: "set_float_mode", args: { active: false } });
    expect(isFloatMode()).toBe(false);
    expect(attributes.has("data-float")).toBe(false);
  });

  test("a refused float (fullscreen) leaves the window as it is", async () => {
    answer = () => {
      throw new Error("FLOAT_FULLSCREEN");
    };
    const quiet = console.error;
    console.error = () => {};
    try {
      expect(await enterFloat(16 / 9)).toBe(false);
    } finally {
      console.error = quiet;
    }
    expect(isFloatMode()).toBe(false);
    expect(attributes.has("data-float")).toBe(false);
  });

  test("a new film refits only a floating window", async () => {
    refitFloat(1);
    expect(calls).toEqual([]);
    await enterFloat(16 / 9);
    refitFloat(1);
    expect(calls.at(-1)).toEqual({ command: "refit_float", args: { aspect: 1 } });
  });

  test("a film of the shape the window already has sends nothing", async () => {
    await enterFloat(2.39);
    refitFloat(2.39);
    refitFloat(2.392);
    refitFloat(0);
    expect(calls.map((c) => c.command)).toEqual(["set_float_mode"]);
    refitFloat(16 / 9);
    refitFloat(16 / 9);
    expect(calls.filter((c) => c.command === "refit_float")).toEqual([{ command: "refit_float", args: { aspect: 16 / 9 } }]);
  });

  test("a song or an unknown size floats as 16:9", () => {
    expect(floatAspect(1920, 800)).toBe(2.4);
    expect(floatAspect(0, 0)).toBeCloseTo(16 / 9);
    expect(floatAspect(undefined, undefined)).toBeCloseTo(16 / 9);
  });
});
