// The Oracle: which chunk of the film is read next, when the picture is
// softened, and how the controller keeps the look-ahead in front of the playhead.
import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { stubInvoke } from "./tauri-stub";

interface Call {
  chunk: number;
  urgent: boolean;
  settled: boolean;
  resolve: (reply: { chunk_sec: number; chunks: Record<string, [number, number][]> }) => void;
  reject: (error: string) => void;
}

/** Every chunk read that reached the backend, oldest first. */
const calls: Call[] = [];
let cancels = 0;
/** Every message shown on screen, oldest first. */
const shown: string[] = [];

stubInvoke((command: string, args?: { chunk?: number; urgent?: boolean }) => {
  if (command === "scan_flashes") {
    // The backend's rule: a new request replaces the one in flight.
    const last = calls.at(-1);
    if (last && !last.settled) {
      last.settled = true;
      last.reject("TaskCancelled");
    }
    return new Promise((resolve, reject) => {
      calls.push({ chunk: Number(args?.chunk), urgent: args?.urgent === true, settled: false, resolve, reject });
    });
  }
  if (command === "cancel_flash_scan") cancels += 1;
  return Promise.resolve(undefined);
});
mock.module("../src/i18n", () => ({ getEffectiveLocale: () => "en" }));

const {
  HORIZON_SEC,
  LEAD_SEC,
  TAIL_SEC,
  URGENT_WITHIN_SEC,
  chunkOf,
  isUrgent,
  joinRanges,
  nextChunk,
  nextSoftenChange,
  pictureBox,
  softenedAt,
} = await import("../src/utils/oraclePlan");
const { getOracleSnapshot, isOracleEnabled, oracleOnPoll, setOracleEnabled } = await import("../src/utils/oracle");
const { MENU_ADDITIONS, withAdditions } = await import("../src/utils/menuAdditions");
const { DEFAULT_LAYOUT } = await import("../src/utils/contextMenuLayout");
const { isMenuItemId } = await import("../src/utils/contextMenuRegistry");

const CHUNK = 120;

describe("the look-ahead", () => {
  test("a moment of the film belongs to one chunk", () => {
    expect(chunkOf(0, CHUNK)).toBe(0);
    expect(chunkOf(119.9, CHUNK)).toBe(0);
    expect(chunkOf(120, CHUNK)).toBe(1);
    expect(chunkOf(-5, CHUNK)).toBe(0);
    expect(chunkOf(Number.NaN, CHUNK)).toBe(0);
  });

  test("the nearest chunk in front of the playhead is read first", () => {
    expect(nextChunk(0, 7200, CHUNK, new Set())).toBe(0);
    expect(nextChunk(130, 7200, CHUNK, new Set())).toBe(1);
    expect(nextChunk(130, 7200, CHUNK, new Set([1]))).toBe(2);
    // Chunks behind the playhead are never asked for.
    expect(nextChunk(500, 7200, CHUNK, new Set([4, 5]))).toBe(6);
  });

  test("it stops at the horizon and at the end of the film", () => {
    const reach = chunkOf(HORIZON_SEC, CHUNK);
    const all = new Set(Array.from({ length: reach + 1 }, (_, index) => index));
    expect(nextChunk(0, 7200, CHUNK, all)).toBeNull();
    // A film of 130 seconds has two chunks; the second holds its last ten seconds.
    expect(nextChunk(0, 130, CHUNK, new Set([0]))).toBe(1);
    expect(nextChunk(0, 130, CHUNK, new Set([0, 1]))).toBeNull();
    // A film that ends exactly on a chunk's edge has no empty chunk after it.
    expect(nextChunk(0, 120, CHUNK, new Set([0]))).toBeNull();
  });

  test("the chunk the playhead is in or about to enter is urgent", () => {
    expect(isUrgent(0, 0, CHUNK)).toBe(true);
    expect(isUrgent(1, 50, CHUNK)).toBe(false);
    expect(isUrgent(1, CHUNK - URGENT_WITHIN_SEC, CHUNK)).toBe(true);
    expect(isUrgent(2, 130, CHUNK)).toBe(false);
    // A film played faster reaches the next chunk sooner.
    expect(isUrgent(1, 70, CHUNK, 3)).toBe(true);
  });

  test("nothing is read without a length or a position", () => {
    expect(nextChunk(0, 0, CHUNK, new Set())).toBeNull();
    expect(nextChunk(Number.NaN, 7200, CHUNK, new Set())).toBeNull();
    expect(nextChunk(0, 7200, 0, new Set())).toBeNull();
  });
});

describe("when the picture is softened", () => {
  test("stretches from every chunk are put in order and close ones joined", () => {
    const joined = joinRanges([[[300, 302]], [[10, 12], [13, 14]], [[119.5, 121]], [[120.2, 123]]]);
    expect(joined).toEqual([
      [10, 14],
      [119.5, 123],
      [300, 302],
    ]);
    expect(joinRanges([[[5, 6]], [[9, 10]]])).toEqual([
      [5, 6],
      [9, 10],
    ]);
    expect(joinRanges([[[Number.NaN, 4]], [[8, 7]]])).toEqual([]);
  });

  test("it is on from just before a stretch to just after it", () => {
    const ranges = [[10, 12]] as const;
    expect(softenedAt(ranges, 10 - LEAD_SEC - 0.01)).toBe(false);
    expect(softenedAt(ranges, 10 - LEAD_SEC + 0.01)).toBe(true);
    expect(softenedAt(ranges, 11)).toBe(true);
    expect(softenedAt(ranges, 12 + TAIL_SEC - 0.01)).toBe(true);
    expect(softenedAt(ranges, 12 + TAIL_SEC + 0.01)).toBe(false);
    expect(softenedAt([], 11)).toBe(false);
  });

  test("a film played faster is softened earlier, by the same time on the clock", () => {
    const ranges = [[10, 12]] as const;
    expect(softenedAt(ranges, 10 - 3 * LEAD_SEC + 0.01, 3)).toBe(true);
    expect(softenedAt(ranges, 10 - 3 * LEAD_SEC - 0.01, 3)).toBe(false);
    // Slower than normal never shortens the lead.
    expect(softenedAt(ranges, 10 - LEAD_SEC + 0.01, 0.5)).toBe(true);
  });

  test("the next change is the nearest edge still ahead", () => {
    const ranges = [
      [10, 12],
      [40, 41],
    ] as const;
    expect(nextSoftenChange(ranges, 0)).toBeCloseTo(10 - LEAD_SEC);
    expect(nextSoftenChange(ranges, 11)).toBeCloseTo(12 + TAIL_SEC);
    expect(nextSoftenChange(ranges, 20)).toBeCloseTo(40 - LEAD_SEC);
    expect(nextSoftenChange(ranges, 50)).toBeNull();
  });
});

describe("where the picture is", () => {
  test("bars above and below leave the middle", () => {
    expect(pictureBox({ w: 1280, h: 720, mt: 92, mb: 92, ml: 0, mr: 0 })).toEqual({
      left: 0,
      top: (92 / 720) * 100,
      width: 100,
      height: (536 / 720) * 100,
    });
  });

  test("bars at the sides leave the middle", () => {
    const box = pictureBox({ w: 1280, h: 720, mt: 0, mb: 0, ml: 160, mr: 160 });
    expect(box.left).toBeCloseTo(12.5);
    expect(box.width).toBeCloseTo(75);
    expect(box.height).toBe(100);
  });

  test("an unusable layout takes the whole area", () => {
    const whole = { left: 0, top: 0, width: 100, height: 100 };
    expect(pictureBox(null)).toEqual(whole);
    expect(pictureBox({ w: 0, h: 0, mt: 0, mb: 0, ml: 0, mr: 0 })).toEqual(whole);
    expect(pictureBox({ w: 100, h: 100, mt: 60, mb: 60, ml: 0, mr: 0 })).toEqual(whole);
    expect(pictureBox({ w: 100, h: 100, mt: -5, mb: Number.NaN, ml: 0, mr: 0 })).toEqual(whole);
  });
});

describe("the menu entry", () => {
  const item = (id: string) => ({ type: "item" as const, id }) as (typeof DEFAULT_LAYOUT)[number];
  const ids = (layout: typeof DEFAULT_LAYOUT) => layout.map((entry) => (entry.type === "item" ? entry.id : "|"));
  const never = () => false;

  test("The Oracle is a known entry and sits after Ghosts in a new menu", () => {
    expect(isMenuItemId("oracle")).toBe(true);
    const order = ids(DEFAULT_LAYOUT);
    expect(order.indexOf("oracle")).toBe(order.indexOf("ghosts") + 1);
    expect(MENU_ADDITIONS.every((addition) => isMenuItemId(addition.id) && isMenuItemId(addition.after))).toBe(true);
  });

  test("a menu arranged before it existed gets it once, next to Ghosts", () => {
    const saved = [item("open_file"), { type: "divider" as const }, item("ghosts"), item("settings")];
    expect(ids(withAdditions(saved, never))).toEqual(["open_file", "|", "ghosts", "oracle", "settings"]);
    // Without Ghosts it goes to the end.
    expect(ids(withAdditions([item("open_file"), item("settings")], never))).toEqual(["open_file", "settings", "oracle"]);
  });

  test("it is not added twice, and not again once it was offered", () => {
    const has = [item("oracle"), item("ghosts")];
    expect(withAdditions(has, never)).toBe(has);
    const removed = [item("open_file"), item("ghosts")];
    expect(withAdditions(removed, () => true)).toBe(removed);
  });
});

describe("the controller", () => {
  const FILM = "film.mkv";
  let now = 1000;
  const globals = globalThis as { window?: unknown };
  const hadWindow = "window" in globals;
  const realWindow = globals.window;
  let clock: ReturnType<typeof spyOn> | undefined;

  /** Lets every settled promise run its handlers. */
  const settle = async () => {
    for (let turn = 0; turn < 5; turn++) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const answer = (call: Call, chunks: Record<string, [number, number][]>) => {
    call.settled = true;
    call.resolve({ chunk_sec: CHUNK, chunks });
  };
  const fail = (call: Call, error: string) => {
    call.settled = true;
    call.reject(error);
  };
  const poll = (position: number, extra: Partial<Parameters<typeof oracleOnPoll>[0]> = {}) =>
    oracleOnPoll({ path: FILM, position, duration: 7200, paused: true, speed: 1, has_video: true, ...extra });

  beforeAll(() => {
    // The controller sets timers and sends events through `window`; there is no browser here.
    globals.window = {
      setTimeout,
      clearTimeout,
      dispatchEvent: (event: Event) => {
        if (event.type === "show-osd") shown.push((event as CustomEvent<{ text: string }>).detail.text);
        return true;
      },
    };
    clock = spyOn(performance, "now").mockImplementation(() => now);
  });

  afterAll(() => {
    setOracleEnabled(false);
    clock?.mockRestore();
    if (hadWindow) globals.window = realWindow;
    else delete globals.window;
  });

  beforeEach(async () => {
    setOracleEnabled(false);
    for (const call of calls) if (!call.settled) answer(call, {});
    await settle();
    calls.length = 0;
    cancels = 0;
    shown.length = 0;
    now += 600_000;
  });

  test("switched off, it asks for nothing", () => {
    expect(isOracleEnabled()).toBe(false);
    poll(0);
    expect(calls).toHaveLength(0);
    expect(getOracleSnapshot()).toEqual({ enabled: false, softening: false });
  });

  test("it reads the chunks in front of the playhead one after another, then rests", async () => {
    setOracleEnabled(true);
    poll(130);
    expect(calls.map((call) => call.chunk)).toEqual([1]);
    // A poll while the read is in flight asks for nothing more.
    poll(131);
    expect(calls).toHaveLength(1);

    answer(calls[0], { "1": [] });
    await settle();
    expect(calls.map((call) => call.chunk)).toEqual([1, 2]);
    // The chunk under the playhead is urgent; the one two minutes on is not.
    expect(calls.map((call) => call.urgent)).toEqual([true, false]);
    answer(calls[1], { "1": [], "2": [] });
    await settle();
    answer(calls[2], { "1": [], "2": [], "3": [] });
    await settle();
    // 130 s plus the horizon ends in chunk 3: everything in reach is read.
    expect(calls.map((call) => call.chunk)).toEqual([1, 2, 3]);
    poll(140);
    expect(calls).toHaveLength(3);
  });

  test("an answer carries chunks read in earlier viewings, and they are not read again", async () => {
    setOracleEnabled(true);
    poll(0);
    answer(calls[0], { "0": [], "1": [], "2": [[250, 252]] });
    await settle();
    expect(calls.map((call) => call.chunk)).toEqual([0]);
    poll(249.7);
    expect(getOracleSnapshot().softening).toBe(true);
  });

  test("a seek moves the look-ahead to where the playhead now is", async () => {
    setOracleEnabled(true);
    poll(0);
    expect(calls.map((call) => call.chunk)).toEqual([0]);
    poll(3000);
    await settle();
    expect(calls.map((call) => call.chunk)).toEqual([0, 25]);
    answer(calls[1], { "25": [] });
    await settle();
    expect(calls.map((call) => call.chunk)).toEqual([0, 25, 26]);
  });

  test("a background read the playhead catches up with is asked for again as urgent", async () => {
    setOracleEnabled(true);
    poll(10);
    answer(calls[0], { "0": [] });
    await settle();
    expect(calls.map((call) => [call.chunk, call.urgent])).toEqual([
      [0, true],
      [1, false],
    ]);
    // Still far from chunk 1: the background read is left to finish.
    poll(60);
    expect(calls).toHaveLength(2);
    poll(CHUNK - 5);
    await settle();
    expect(calls.map((call) => [call.chunk, call.urgent])).toEqual([
      [0, true],
      [1, false],
      [1, true],
    ]);
    // Urgent already: no further request.
    poll(CHUNK + 1);
    expect(calls).toHaveLength(3);
  });

  test("the picture is softened around a stretch and released after it", async () => {
    setOracleEnabled(true);
    poll(0);
    answer(calls[0], { "0": [[30, 32]] });
    await settle();
    expect(getOracleSnapshot().softening).toBe(false);
    poll(29.8);
    expect(getOracleSnapshot().softening).toBe(true);
    poll(31);
    expect(getOracleSnapshot().softening).toBe(true);
    poll(33);
    expect(getOracleSnapshot().softening).toBe(false);
  });

  test("switching off releases the picture and stops the read", async () => {
    setOracleEnabled(true);
    poll(0);
    answer(calls[0], { "0": [[1, 5]] });
    await settle();
    poll(2);
    expect(getOracleSnapshot().softening).toBe(true);
    setOracleEnabled(false);
    expect(getOracleSnapshot()).toEqual({ enabled: false, softening: false });
    expect(cancels).toBe(1);
  });

  test("a song or a file with no picture is left alone", () => {
    setOracleEnabled(true);
    poll(0, { has_video: false });
    poll(0, { video_track: false });
    poll(0, { path: "" });
    expect(calls).toHaveLength(0);
  });

  test("a file that cannot be read ahead is not asked for again", async () => {
    setOracleEnabled(true);
    poll(0);
    fail(calls[0], "OracleSourceUnavailable");
    await settle();
    now += 60_000;
    poll(1);
    expect(calls).toHaveLength(1);
  });

  test("a chunk that fails twice is skipped, so the look-ahead goes on", async () => {
    setOracleEnabled(true);
    poll(0);
    fail(calls[0], "OracleFfmpegRead: broken");
    await settle();
    // Not at once: a failing read is not hammered.
    poll(1);
    expect(calls).toHaveLength(1);
    now += 16_000;
    poll(2);
    expect(calls.map((call) => call.chunk)).toEqual([0, 0]);
    fail(calls[1], "OracleFfmpegRead: broken");
    await settle();
    now += 16_000;
    poll(3);
    expect(calls.map((call) => call.chunk)).toEqual([0, 0, 1]);
  });

  test("the viewer is told once that a part of the film could not be checked", async () => {
    const unchecked = "The Oracle could not check a part of this film";
    setOracleEnabled(true);
    poll(0);
    fail(calls[0], "OracleFfmpegRead: broken");
    await settle();
    // One failed read is tried again before anything is said.
    expect(shown).not.toContain(unchecked);
    now += 16_000;
    poll(1);
    fail(calls[1], "OracleFfmpegRead: broken");
    await settle();
    expect(shown.filter((text) => text === unchecked)).toHaveLength(1);
    // A second part that cannot be read says nothing more.
    for (let attempt = 0; attempt < 2; attempt++) {
      now += 16_000;
      poll(2);
      fail(calls.at(-1)!, "OracleFfmpegRead: broken");
      await settle();
    }
    expect(calls.map((call) => call.chunk)).toEqual([0, 0, 1, 1]);
    expect(shown.filter((text) => text === unchecked)).toHaveLength(1);
  });

  test("another film starts from nothing", async () => {
    setOracleEnabled(true);
    poll(0);
    answer(calls[0], { "0": [[1, 5]], "1": [], "2": [] });
    await settle();
    poll(2);
    expect(getOracleSnapshot().softening).toBe(true);
    poll(2, { path: "other.mkv" });
    expect(getOracleSnapshot().softening).toBe(false);
    expect(calls.map((call) => call.chunk)).toEqual([0, 0]);
  });
});
