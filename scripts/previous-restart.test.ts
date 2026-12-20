// "Previous": when it starts the film again and when it goes to the previous
// file, what the viewer can set, and that every way to ask for it follows the rule.
import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { Glob } from "bun";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stubInvoke } from "./tauri-stub";

/** What the backend would say about the film; each test sets what it needs. */
let film: { position: number; duration: number; eof_reached?: boolean } | null = null;
let refusePrevious = false;

/** Every command that reached the backend, oldest first, with its arguments. */
const commands: { name: string; args?: Record<string, unknown> }[] = [];
/** Every message shown on screen and every other event sent, oldest first. */
const shown: string[] = [];
const events: string[] = [];

stubInvoke((command: string, args?: Record<string, unknown>) => {
  commands.push({ name: command, args });
  switch (command) {
    case "get_playback_state":
      return film ? Promise.resolve(film) : Promise.reject("no film");
    case "playlist_prev":
      return refusePrevious ? Promise.reject("no previous file") : Promise.resolve(undefined);
    default:
      return Promise.resolve(undefined);
  }
});
mock.module("../src/i18n", () => ({ getEffectiveLocale: () => "en" }));

const {
  DEFAULT_PERCENT,
  MAX_PERCENT,
  MIN_PERCENT,
  WALK_BACK_MS,
  cleanPercent,
  getPreviousRestart,
  goPrevious,
  restartsFirst,
  setPreviousRestart,
} = await import("../src/utils/previousRestart");
const { previousRestartText } = await import("../src/utils/previousRestartText");

const ON = { enabled: true, percent: DEFAULT_PERCENT };
const names = () => commands.map((command) => command.name);

const globals = globalThis as { window?: unknown; localStorage?: unknown };
const had = { window: "window" in globals, localStorage: "localStorage" in globals };
const real = { window: globals.window, localStorage: globals.localStorage };
const stored = new Map<string, string>();
/** The page's clock, moved by hand. */
let now = 1000;
let clock: ReturnType<typeof spyOn> | undefined;

beforeAll(() => {
  clock = spyOn(performance, "now").mockImplementation(() => now);
  // There is no browser here: the setting is kept in a map and events are written down.
  globals.localStorage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
  };
  globals.window = {
    dispatchEvent: (event: Event) => {
      if (event.type === "show-osd") shown.push((event as CustomEvent<{ text: string }>).detail.text);
      else events.push(event.type);
      return true;
    },
  };
});

afterAll(() => {
  clock?.mockRestore();
  if (had.window) globals.window = real.window;
  else delete globals.window;
  if (had.localStorage) globals.localStorage = real.localStorage;
  else delete globals.localStorage;
});

beforeEach(() => {
  // Long past any walk back an earlier test began.
  now += 10 * WALK_BACK_MS;
  stored.clear();
  commands.length = 0;
  shown.length = 0;
  events.length = 0;
  film = null;
  refusePrevious = false;
});

describe("when previous starts the film again", () => {
  test("once a tenth of a two-hour film has played, not before", () => {
    expect(restartsFirst(0, 7200, ON)).toBe(false);
    expect(restartsFirst(719.9, 7200, ON)).toBe(false);
    expect(restartsFirst(720, 7200, ON)).toBe(true);
    expect(restartsFirst(7200, 7200, ON)).toBe(true);
  });

  test("a three-minute song restarts after 18 seconds", () => {
    expect(restartsFirst(17.9, 180, ON)).toBe(false);
    expect(restartsFirst(18, 180, ON)).toBe(true);
  });

  test("the share is the viewer's", () => {
    const half = { enabled: true, percent: 50 };
    expect(restartsFirst(3599, 7200, half)).toBe(false);
    expect(restartsFirst(3600, 7200, half)).toBe(true);
    expect(restartsFirst(72, 7200, { enabled: true, percent: 1 })).toBe(true);
  });

  test("never when the rule is off", () => {
    expect(restartsFirst(7000, 7200, { enabled: false, percent: DEFAULT_PERCENT })).toBe(false);
  });

  test("never for a stream with no known length", () => {
    expect(restartsFirst(500, 0, ON)).toBe(false);
    expect(restartsFirst(500, Number.NaN, ON)).toBe(false);
    expect(restartsFirst(Number.NaN, 7200, ON)).toBe(false);
    expect(restartsFirst(500, Number.POSITIVE_INFINITY, ON)).toBe(false);
  });

  test("a share out of range is brought into it", () => {
    expect(cleanPercent(0)).toBe(MIN_PERCENT);
    expect(cleanPercent(-5)).toBe(MIN_PERCENT);
    expect(cleanPercent(150)).toBe(MAX_PERCENT);
    expect(cleanPercent(12.6)).toBe(13);
    expect(cleanPercent("25")).toBe(DEFAULT_PERCENT);
    expect(cleanPercent(Number.NaN)).toBe(DEFAULT_PERCENT);
  });
});

describe("the setting", () => {
  test("is on at ten percent until the viewer changes it", () => {
    expect(getPreviousRestart()).toEqual({ enabled: true, percent: 10 });
  });

  test("is kept, and the rest of the interface is told", () => {
    setPreviousRestart({ enabled: false, percent: 35 });
    expect(getPreviousRestart()).toEqual({ enabled: false, percent: 35 });
    expect(events).toEqual(["l-mpv-settings-changed"]);
  });

  test("a stored share out of range is brought into it", () => {
    setPreviousRestart({ enabled: true, percent: 400 });
    expect(getPreviousRestart().percent).toBe(MAX_PERCENT);
  });

  test("what cannot be read falls back to the defaults, part by part", () => {
    stored.set("l-mpv-previous-restart", "not json");
    expect(getPreviousRestart()).toEqual({ enabled: true, percent: 10 });
    stored.set("l-mpv-previous-restart", JSON.stringify({ enabled: false }));
    expect(getPreviousRestart()).toEqual({ enabled: false, percent: 10 });
    stored.set("l-mpv-previous-restart", JSON.stringify({ enabled: "yes", percent: 20 }));
    expect(getPreviousRestart()).toEqual({ enabled: true, percent: 20 });
    stored.set("l-mpv-previous-restart", "[]");
    expect(getPreviousRestart()).toEqual({ enabled: true, percent: 10 });
  });
});

describe("pressing previous", () => {
  test("early in the film goes to the previous file", async () => {
    film = { position: 60, duration: 7200 };
    await goPrevious();
    expect(names()).toEqual(["get_playback_state", "playlist_prev"]);
    expect(shown).toEqual([]);
  });

  test("past the share starts the film again and says so", async () => {
    film = { position: 3000, duration: 7200 };
    await goPrevious();
    expect(names()).toEqual(["get_playback_state", "seek_absolute"]);
    expect(commands[1].args).toEqual({ seconds: 0 });
    expect(shown).toEqual([previousRestartText().restarted]);
    expect(events).toEqual(["l-mpv-force-poll"]);
  });

  test("a second press, with the film back at its start, goes to the previous file", async () => {
    film = { position: 3000, duration: 7200 };
    await goPrevious();
    film = { position: 1.2, duration: 7200 };
    await goPrevious();
    expect(names()).toEqual(["get_playback_state", "seek_absolute", "get_playback_state", "playlist_prev"]);
  });

  test("a restart leaves the viewer's pause alone", async () => {
    film = { position: 3000, duration: 7200 };
    await goPrevious();
    expect(names()).not.toContain("set_pause");
    expect(names()).not.toContain("toggle_pause");
  });

  test("a film stopped at its end plays again from the start", async () => {
    film = { position: 7200, duration: 7200, eof_reached: true };
    await goPrevious();
    expect(names()).toEqual(["get_playback_state", "set_pause"]);
    expect(commands[1].args).toEqual({ paused: false });
    expect(shown).toEqual([previousRestartText().restarted]);

    commands.length = 0;
    film = { position: 7199.8, duration: 7200 };
    await goPrevious();
    expect(names()).toEqual(["get_playback_state", "set_pause"]);
  });

  test("with the rule off it goes to the previous file without looking at the film", async () => {
    setPreviousRestart({ enabled: false, percent: 10 });
    film = { position: 7000, duration: 7200 };
    await goPrevious();
    expect(names()).toEqual(["playlist_prev"]);
  });

  test("with the viewer's own share", async () => {
    setPreviousRestart({ enabled: true, percent: 50 });
    film = { position: 3000, duration: 7200 };
    await goPrevious();
    expect(names()).toEqual(["get_playback_state", "playlist_prev"]);

    // Later, in another film: the walk back that jump began is over.
    commands.length = 0;
    now += WALK_BACK_MS + 1;
    film = { position: 3700, duration: 7200 };
    await goPrevious();
    expect(names()).toEqual(["get_playback_state", "seek_absolute"]);
  });

  test("when the film's position cannot be read it goes to the previous file", async () => {
    film = null;
    await goPrevious();
    expect(names()).toEqual(["get_playback_state", "playlist_prev"]);
  });

  test("a refusal from the backend reaches the caller, as before", async () => {
    film = { position: 10, duration: 7200 };
    refusePrevious = true;
    await expect(goPrevious()).rejects.toBe("no previous file");
  });
});

describe("walking back through files", () => {
  /** A film left past the share: where a previous file would open again. */
  const LEFT_AT_HALF = { position: 3600, duration: 7200 };

  test("a press soon after a jump goes back again, though the new file opened past the share", async () => {
    film = { position: 60, duration: 7200 };
    await goPrevious();
    film = LEFT_AT_HALF;
    now += 1500;
    await goPrevious();
    expect(names()).toEqual(["get_playback_state", "playlist_prev", "playlist_prev"]);
    expect(shown).toEqual([]);
  });

  test("each jump gives the next press the same time", async () => {
    film = { position: 60, duration: 7200 };
    await goPrevious();
    film = LEFT_AT_HALF;
    for (let press = 0; press < 3; press++) {
      now += WALK_BACK_MS - 500;
      await goPrevious();
    }
    expect(names().filter((name) => name === "playlist_prev")).toHaveLength(4);
    expect(names()).not.toContain("seek_absolute");
  });

  test("the time runs to its last millisecond, and then the share rules again", async () => {
    film = { position: 60, duration: 7200 };
    await goPrevious();
    film = LEFT_AT_HALF;
    now += WALK_BACK_MS;
    await goPrevious();
    expect(names()).toEqual(["get_playback_state", "playlist_prev", "playlist_prev"]);

    commands.length = 0;
    now += WALK_BACK_MS + 1;
    await goPrevious();
    expect(names()).toEqual(["get_playback_state", "seek_absolute"]);
    expect(shown).toEqual([previousRestartText().restarted]);
  });

  test("restart, back, back: three quick presses from deep in a film", async () => {
    film = LEFT_AT_HALF;
    await goPrevious();
    film = { position: 0.8, duration: 7200 };
    now += 900;
    await goPrevious();
    film = LEFT_AT_HALF;
    now += 900;
    await goPrevious();
    expect(names()).toEqual(["get_playback_state", "seek_absolute", "get_playback_state", "playlist_prev", "playlist_prev"]);
  });

  test("a restart starts no walk: a press soon after it still looks at the film", async () => {
    film = LEFT_AT_HALF;
    await goPrevious();
    now += 500;
    await goPrevious();
    expect(names()).toEqual(["get_playback_state", "seek_absolute", "get_playback_state", "seek_absolute"]);
  });

  test("a refused jump starts no walk", async () => {
    film = { position: 60, duration: 7200 };
    refusePrevious = true;
    await expect(goPrevious()).rejects.toBe("no previous file");
    refusePrevious = false;
    commands.length = 0;
    film = LEFT_AT_HALF;
    now += 500;
    await goPrevious();
    expect(names()).toEqual(["get_playback_state", "seek_absolute"]);
  });

  test("with the rule off there is nothing to walk past", async () => {
    setPreviousRestart({ enabled: false, percent: 10 });
    film = LEFT_AT_HALF;
    await goPrevious();
    now += 500;
    await goPrevious();
    expect(names()).toEqual(["playlist_prev", "playlist_prev"]);
  });
});

describe("every way to ask for previous", () => {
  test("goes through the rule: nothing else calls the backend's previous", () => {
    const root = join(import.meta.dir, "..", "src");
    const callers: string[] = [];
    for (const file of new Glob("**/*.{ts,tsx}").scanSync(root)) {
      if (readFileSync(join(root, file), "utf8").includes('"playlist_prev"')) callers.push(file.replaceAll("\\", "/"));
    }
    expect(callers).toEqual(["utils/previousRestart.ts"]);
  });
});
