// Living subtitles and the subtitle search window read the same track through
// one shared reader. The backend reads one track at a time and a new request
// cancels the one in flight, so the two must never ask against each other.
import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { stubInvoke } from "./tauri-stub";
import type { SubtitleLine } from "../src/components/subtitles/subtitleTypes";

const CANCELLED = "Subtitle extraction cancelled";

interface Call {
  trackId: number;
  settled: boolean;
  resolve: (lines: SubtitleLine[]) => void;
  reject: (error: string) => void;
}

/** Every read of a track that reached the backend, oldest first. */
const calls: Call[] = [];

stubInvoke((command: string, args?: { trackId?: number }) => {
  if (command === "analyze_subtitle_track") {
    // The backend's rule: a new request cancels the one in flight.
    const last = calls.at(-1);
    if (last && !last.settled) {
      last.settled = true;
      last.reject(CANCELLED);
    }
    return new Promise<SubtitleLine[]>((resolve, reject) => {
      calls.push({ trackId: Number(args?.trackId), settled: false, resolve, reject });
    });
  }
  if (command === "get_sub_delay") return Promise.resolve(0);
  if (command === "get_elastic_envelope") return Promise.reject("ElasticNoAudio");
  return Promise.resolve(undefined);
});
mock.module("../src/i18n", () => ({ getEffectiveLocale: () => "en" }));

const { requestSubtitleLines, wouldCancelAnotherReader } = await import("../src/utils/subtitleLines");
const { getLivingSubsSnapshot, livingSubsOnPoll, setLivingSubsEnabled } = await import("../src/utils/livingSubs");

const FILM = "film.mkv";
const LINES: SubtitleLine[] = [
  { index: 0, start: 1, end: 3, text: "It was a quiet night." },
  { index: 1, start: 5, end: 7, text: "Then the lamp came on." },
];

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
const release = (call: Call, lines: SubtitleLine[] = LINES) => {
  call.settled = true;
  call.resolve(lines);
};
const poll = (sid: number) =>
  livingSubsOnPoll({ path: FILM, position: 0, paused: true, speed: 1, current_aid: "1", current_sid: String(sid) });

beforeAll(() => {
  // The controller sets timers and sends events through `window`; there is no browser here.
  globals.window = { setTimeout, clearTimeout, dispatchEvent: () => true };
  clock = spyOn(performance, "now").mockImplementation(() => now);
});

afterAll(() => {
  clock?.mockRestore();
  if (hadWindow) globals.window = realWindow;
  else delete globals.window;
});

beforeEach(async () => {
  setLivingSubsEnabled(false);
  for (const call of calls) if (!call.settled) release(call, []);
  await settle();
  calls.length = 0;
  now += 60_000;
});

describe("one shared read of a track", () => {
  test("two readers of the same track share one request", async () => {
    const search = requestSubtitleLines(FILM, 1, "search");
    const living = requestSubtitleLines(FILM, 1, "living");
    expect(calls).toHaveLength(1);
    release(calls[0]);
    expect(await search).toEqual(LINES);
    expect(await living).toEqual(LINES);
  });

  test("a read that was replaced is not joined", async () => {
    const first = requestSubtitleLines(FILM, 1, "search").catch((error) => error);
    const other = requestSubtitleLines(FILM, 2, "search").catch((error) => error);
    const again = requestSubtitleLines(FILM, 1, "search");
    expect(calls.map((call) => call.trackId)).toEqual([1, 2, 1]);
    release(calls[2]);
    expect(await first).toBe(CANCELLED);
    expect(await other).toBe(CANCELLED);
    expect(await again).toEqual(LINES);
  });

  test("only a read that someone else waits for counts as another reader's", async () => {
    const search = requestSubtitleLines(FILM, 2, "search");
    expect(wouldCancelAnotherReader(FILM, 1, "living")).toBe(true);
    expect(wouldCancelAnotherReader(FILM, 2, "living")).toBe(false);
    expect(wouldCancelAnotherReader(FILM, 1, "search")).toBe(false);
    release(calls[0]);
    await search;
    await settle();
    expect(wouldCancelAnotherReader(FILM, 1, "living")).toBe(false);
  });
});

describe("Living subtitles beside the search window", () => {
  test("the search window's read survives Living subtitles asking for the same track", async () => {
    const search = requestSubtitleLines(FILM, 1, "search");
    setLivingSubsEnabled(true);
    poll(1);
    expect(calls).toHaveLength(1);
    now += 1600;
    poll(1);
    expect(calls).toHaveLength(1);

    release(calls[0]);
    expect(await search).toEqual(LINES);
    await settle();
    expect(getLivingSubsSnapshot().status).toBe("ready");
  });

  test("Living subtitles waits while the search window reads another track", async () => {
    const search = requestSubtitleLines(FILM, 2, "search");
    setLivingSubsEnabled(true);
    poll(1);
    now += 5000;
    poll(1);
    expect(calls).toHaveLength(1);
    expect(getLivingSubsSnapshot().status).toBe("waiting");

    release(calls[0]);
    expect(await search).toEqual(LINES);
    await settle();
    poll(1);
    expect(calls.map((call) => call.trackId)).toEqual([2, 1]);
    release(calls[1]);
    await settle();
    expect(getLivingSubsSnapshot().status).toBe("ready");
  });

  test("cancelled by the search window, it asks again only after that read has ended", async () => {
    setLivingSubsEnabled(true);
    poll(1);
    const search = requestSubtitleLines(FILM, 2, "search");
    await settle();
    expect(calls.map((call) => call.trackId)).toEqual([1, 2]);
    expect(getLivingSubsSnapshot().status).toBe("waiting");

    now += 1600;
    poll(1);
    expect(calls).toHaveLength(2);

    release(calls[1]);
    expect(await search).toEqual(LINES);
    await settle();
    poll(1);
    expect(calls.map((call) => call.trackId)).toEqual([1, 2, 1]);
  });

  test("on its own, a change of track is read at once", async () => {
    setLivingSubsEnabled(true);
    poll(1);
    poll(2);
    expect(calls.map((call) => call.trackId)).toEqual([1, 2]);
    await settle();
    expect(getLivingSubsSnapshot().status).toBe("reading");
    release(calls[1]);
    await settle();
    expect(getLivingSubsSnapshot().status).toBe("ready");
  });
});
