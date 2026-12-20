// Previously: when a recap is offered, what is sent for one, how the playhead
// is taken through its clips and back, and who is not told about those jumps.
import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { stubInvoke } from "./tauri-stub";

interface Line {
  start: number;
  end: number;
  text: string;
}

interface Moment {
  start: number;
  end: number;
  note: string;
}

interface RecapCall {
  args: { until: number; language: string; lines: Line[]; path?: unknown };
  resolve: (reply: { moments: Moment[] }) => void;
  reject: (error: string) => void;
}

/** What the backend would say; each test sets what it needs. */
let returnInfo: { position: number; away_sec: number } | null = null;
let tracks: { id: number; type: string; codec: string }[] = [];
let trackLines: Line[] = [];
let livePosition = 0;

/** Every command that reached the backend, oldest first. */
const commands: string[] = [];
const recapCalls: RecapCall[] = [];
const seeks: number[] = [];
const holds: { path: string; position: number }[] = [];
const tracksRead: number[] = [];
/** Every message shown on screen, oldest first. */
const shown: string[] = [];

stubInvoke((command: string, args?: Record<string, unknown>) => {
  commands.push(command);
  switch (command) {
    case "previously_return":
      return Promise.resolve(returnInfo);
    case "get_tracks":
      return Promise.resolve(tracks);
    case "analyze_subtitle_track":
      tracksRead.push(Number(args?.trackId));
      return Promise.resolve(trackLines);
    case "get_playback_state":
      return Promise.resolve({ position: livePosition });
    case "previously_recap":
      return new Promise((resolve, reject) => {
        recapCalls.push({ args: args as RecapCall["args"], resolve, reject });
      });
    case "previously_hold":
      holds.push({ path: String(args?.path), position: Number(args?.position) });
      return Promise.resolve(undefined);
    case "seek_absolute":
      seeks.push(Number(args?.seconds));
      return Promise.resolve(undefined);
    case "previously_key_state":
      return Promise.resolve("saved");
    case "previously_set_key":
      return String(args?.key).includes(" ") ? Promise.reject("PreviouslyKeyInvalid") : Promise.resolve(undefined);
    default:
      return Promise.resolve(undefined);
  }
});
mock.module("../src/i18n", () => ({ getEffectiveLocale: () => "en" }));

const {
  ARRIVE_TIMEOUT_MS,
  AWAY_MIN_SEC,
  BEFORE_CLIP_SEC,
  MIN_LEFT_SEC,
  MIN_RECAP_AT_SEC,
  MIN_WATCHED_SEC,
  OFFER_SEC,
  PAST_CLIP_SEC,
  awayAmount,
  canRecapAt,
  clipStep,
  linesBefore,
  pickTrack,
  worthOffering,
} = await import("../src/utils/previouslyPlan");
const { getPreviouslySnapshot, previouslyOnPoll, recapNow, refreshKeyState, saveKey, setPreviouslyEnabled } =
  await import("../src/utils/previously");
const { previouslyText } = await import("../src/utils/previouslyText");
const { MENU_ADDITIONS, withAdditions } = await import("../src/utils/menuAdditions");
const { DEFAULT_LAYOUT } = await import("../src/utils/contextMenuLayout");
const { isMenuItemId } = await import("../src/utils/contextMenuRegistry");
const { DEFAULT_HOTKEYS } = await import("../src/utils/hotkeyUtils");

describe("when a recap is offered", () => {
  test("to a viewer who was away a night, well into the film, with film left", () => {
    expect(worthOffering(AWAY_MIN_SEC, MIN_WATCHED_SEC, 7200)).toBe(true);
    expect(worthOffering(AWAY_MIN_SEC - 1, 3000, 7200)).toBe(false);
    expect(worthOffering(AWAY_MIN_SEC, MIN_WATCHED_SEC - 1, 7200)).toBe(false);
    expect(worthOffering(AWAY_MIN_SEC, 7200 - MIN_LEFT_SEC + 1, 7200)).toBe(false);
  });

  test("a recap by hand needs some film behind the playhead", () => {
    expect(canRecapAt(MIN_RECAP_AT_SEC, 7200)).toBe(true);
    expect(canRecapAt(MIN_RECAP_AT_SEC - 1, 7200)).toBe(false);
    expect(canRecapAt(500, 0)).toBe(false);
    expect(canRecapAt(7200, 7200)).toBe(false);
  });

  test("the time away is said in hours, then in days", () => {
    expect(awayAmount(9 * 3600 + 100)).toEqual({ unit: "hours", count: 9 });
    expect(awayAmount(47 * 3600)).toEqual({ unit: "hours", count: 47 });
    expect(awayAmount(48 * 3600)).toEqual({ unit: "days", count: 2 });
    expect(awayAmount(10 * 86400 + 5)).toEqual({ unit: "days", count: 10 });
    expect(previouslyText().offer(3 * 86400)).toBe("Away for 3 days. Recap the story so far?");
    expect(previouslyText().offer(3600)).toBe("Away for an hour. Recap the story so far?");
  });
});

describe("what a recap is made from", () => {
  const sub = (id: number, codec: string) => ({ id, type: "sub", codec });

  test("the subtitle track on screen, when it has text", () => {
    expect(pickTrack([sub(1, "subrip"), sub(2, "ass")], 2)).toBe(2);
  });

  test("otherwise the first track that has text", () => {
    expect(pickTrack([sub(1, "hdmv_pgs_subtitle"), sub(2, "subrip"), sub(3, "ass")], 0)).toBe(2);
    // Picture subtitles on screen cannot be read; the text track is.
    expect(pickTrack([sub(1, "dvd_subtitle"), sub(2, "webvtt")], 1)).toBe(2);
    expect(pickTrack([{ id: 1, type: "audio", codec: "aac" }, sub(1, "mov_text")], 0)).toBe(1);
  });

  test("nothing when the film has no text subtitles", () => {
    expect(pickTrack([], 0)).toBeNull();
    expect(pickTrack([sub(1, "hdmv_pgs_subtitle"), sub(2, "dvb_subtitle")], 1)).toBeNull();
  });

  test("only lines that had left the screen, and only their time and text", () => {
    const lines = [
      { start: 10, end: 12, text: "Seen", style: "Default", index: 1 },
      { start: 20, end: 22, text: "   ", index: 2 },
      { start: 98, end: 101, text: "On screen when they stopped", index: 3 },
      { start: 200, end: 202, text: "Not yet seen", index: 4 },
    ];
    expect(linesBefore(lines, 100)).toEqual([{ start: 10, end: 12, text: "Seen" }]);
    expect(linesBefore(lines, 101)).toHaveLength(2);
  });
});

describe("following a clip", () => {
  const clip = { start: 100, end: 110, note: "" };

  test("a seek that has not landed is waited for", () => {
    expect(clipStep(clip, 40, false)).toBe("wait");
    expect(clipStep(clip, 300, false)).toBe("wait");
  });

  test("the clip is playing from just before its start to its end", () => {
    expect(clipStep(clip, 100 - BEFORE_CLIP_SEC, false)).toBe("inside");
    expect(clipStep(clip, 105, true)).toBe("inside");
    expect(clipStep(clip, 109.99, true)).toBe("inside");
  });

  test("past its end the next clip is due", () => {
    expect(clipStep(clip, 110, true)).toBe("ended");
    expect(clipStep(clip, 110 + PAST_CLIP_SEC, true)).toBe("ended");
  });

  test("anywhere else, the viewer has steered", () => {
    expect(clipStep(clip, 110 + PAST_CLIP_SEC + 0.1, true)).toBe("left");
    expect(clipStep(clip, 50, true)).toBe("left");
  });
});

describe("its place in the interface", () => {
  test("the menu entry is known and sits after The Oracle", () => {
    expect(isMenuItemId("previously")).toBe(true);
    const ids = DEFAULT_LAYOUT.filter((entry) => entry.type === "item").map((entry) => entry.id);
    expect(ids.indexOf("previously")).toBe(ids.indexOf("oracle") + 1);
  });

  test("a menu arranged before the feature existed is offered the entry once", () => {
    expect(MENU_ADDITIONS.some((addition) => addition.id === "previously" && addition.after === "oracle")).toBe(true);
    const saved = [
      { type: "item", id: "ghosts" },
      { type: "item", id: "settings" },
    ] as typeof DEFAULT_LAYOUT;
    const offered = withAdditions(saved, () => false)
      .filter((entry) => entry.type === "item")
      .map((entry) => entry.id);
    expect(offered).toEqual(["ghosts", "oracle", "previously", "settings"]);
    expect(withAdditions(saved, () => true)).toEqual(saved);
  });

  test("its key is not taken by another action", () => {
    expect(DEFAULT_HOTKEYS.recapStory).toEqual(["Shift+KeyP"]);
    const others = Object.entries(DEFAULT_HOTKEYS).filter(([action]) => action !== "recapStory");
    expect(others.some(([, keys]) => keys.includes("Shift+KeyP"))).toBe(false);
  });
});

describe("the controller", () => {
  const FILM = "C:\\Films\\film.mkv";
  const DAY = 86400;
  let now = 1000;
  const globals = globalThis as { window?: unknown };
  const hadWindow = "window" in globals;
  const realWindow = globals.window;
  let clock: ReturnType<typeof spyOn> | undefined;

  /** Lets every settled promise run its handlers. */
  const settle = async () => {
    for (let round = 0; round < 3; round++) {
      for (let turn = 0; turn < 8; turn++) await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };
  const poll = (position: number, extra: Partial<Parameters<typeof previouslyOnPoll>[0]> = {}) => {
    livePosition = position;
    return previouslyOnPoll({
      path: FILM,
      position,
      duration: 7200,
      paused: true,
      speed: 1,
      current_sid: "1",
      has_video: true,
      ...extra,
    });
  };
  const count = (command: string) => commands.filter((name) => name === command).length;
  const story = (): Line[] =>
    Array.from({ length: 40 }, (_, index) => ({ start: 30 + index * 30, end: 33 + index * 30, text: `Line ${index + 1}` }));
  const CLIPS: Moment[] = [
    { start: 100, end: 110, note: "It begins." },
    { start: 400, end: 408, note: "It turns." },
  ];
  /** Asks for a recap at `position` and answers it with `moments`. */
  const startRecap = async (position: number, moments: Moment[] = CLIPS) => {
    poll(position);
    recapNow();
    await settle();
    recapCalls.at(-1)?.resolve({ moments });
    await settle();
  };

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
    setPreviouslyEnabled(false);
    clock?.mockRestore();
    if (hadWindow) globals.window = realWindow;
    else delete globals.window;
  });

  beforeEach(async () => {
    setPreviouslyEnabled(false);
    for (const call of recapCalls) call.reject("TaskCancelled");
    await settle();
    returnInfo = null;
    tracks = [{ id: 1, type: "sub", codec: "subrip" }];
    trackLines = story();
    livePosition = 0;
    commands.length = 0;
    recapCalls.length = 0;
    seeks.length = 0;
    holds.length = 0;
    tracksRead.length = 0;
    shown.length = 0;
    now += 600_000;
  });

  test("switched off, it asks for nothing and says so when called", () => {
    expect(poll(900)).toBe(false);
    expect(commands).toEqual([]);
    recapNow();
    expect(commands).toEqual([]);
    expect(shown).toEqual([previouslyText().isOff]);
  });

  test("a viewer who comes back after days is offered a recap, for a while", async () => {
    returnInfo = { position: 900, away_sec: 3 * DAY };
    setPreviouslyEnabled(true);
    poll(900);
    await settle();
    expect(getPreviouslySnapshot().offerAway).toBeNull();
    poll(900.1);
    expect(getPreviouslySnapshot().offerAway).toBe(3 * DAY);
    // Only the question of how long they were away has gone out.
    expect(commands).toEqual(["previously_return"]);

    now += OFFER_SEC * 1000 - 100;
    poll(900.2);
    expect(getPreviouslySnapshot().offerAway).toBe(3 * DAY);
    now += 200;
    poll(900.3);
    expect(getPreviouslySnapshot().offerAway).toBeNull();
    // It is offered once per opening of the film.
    poll(900.4);
    expect(count("previously_return")).toBe(1);
  });

  test("a short break, an early stop or a film opened afresh gets no offer", async () => {
    setPreviouslyEnabled(true);
    for (const info of [{ position: 900, away_sec: 3600 }, { position: 60, away_sec: 3 * DAY }, null]) {
      returnInfo = info;
      previouslyOnPoll({ path: "", position: 0, duration: 0, paused: true, speed: 1, current_sid: "", has_video: false });
      poll(info?.position ?? 0);
      await settle();
      poll(info?.position ?? 0);
      expect(getPreviouslySnapshot().offerAway).toBeNull();
    }
  });

  test("the length of the film may come a poll late", async () => {
    returnInfo = { position: 900, away_sec: 2 * DAY };
    setPreviouslyEnabled(true);
    poll(900, { duration: 0 });
    await settle();
    poll(900, { duration: 0 });
    expect(getPreviouslySnapshot().offerAway).toBeNull();
    poll(900);
    expect(getPreviouslySnapshot().offerAway).toBe(2 * DAY);
  });

  test("a song is not a story: nothing is asked or offered for it", async () => {
    returnInfo = { position: 900, away_sec: 3 * DAY };
    setPreviouslyEnabled(true);
    expect(poll(900, { has_video: false })).toBe(false);
    // A cover picture counts as video to the player, but not as a video track.
    expect(poll(900, { video_track: false })).toBe(false);
    await settle();
    expect(commands).toEqual([]);
    expect(getPreviouslySnapshot()).toMatchObject({ offerAway: null, canRecap: false });
  });

  test("too early in the film there is nothing to recap", async () => {
    setPreviouslyEnabled(true);
    poll(MIN_RECAP_AT_SEC - 1);
    expect(getPreviouslySnapshot().canRecap).toBe(false);
    recapNow();
    await settle();
    expect(shown.at(-1)).toBe(previouslyText().tooEarly);
    expect(getPreviouslySnapshot().phase).toBe("idle");
    expect(count("previously_recap")).toBe(0);
  });

  test("a recap is made from the lines behind the playhead and nothing else", async () => {
    setPreviouslyEnabled(true);
    poll(605);
    expect(getPreviouslySnapshot().canRecap).toBe(true);
    recapNow();
    await settle();
    expect(getPreviouslySnapshot().phase).toBe("reading");
    expect(tracksRead).toEqual([1]);
    expect(recapCalls).toHaveLength(1);
    const sent = recapCalls[0].args;
    expect(Object.keys(sent).sort()).toEqual(["language", "lines", "until"]);
    expect(sent.until).toBe(605);
    expect(sent.language).toBe("en");
    // Lines end at 33, 63, and so on: twenty have left the screen by 605, the last of them at 603.
    expect(sent.lines).toHaveLength(20);
    expect(sent.lines.at(-1)).toEqual({ start: 600, end: 603, text: "Line 20" });
    expect(sent.lines.every((line) => line.end <= 605)).toBe(true);
    // Nothing moves until the answer is here.
    expect(seeks).toEqual([]);
    expect(holds).toEqual([]);
  });

  test("the clips play in order and the film returns to where the viewer left off", async () => {
    setPreviouslyEnabled(true);
    await startRecap(605);
    expect(getPreviouslySnapshot()).toMatchObject({ phase: "playing", index: 0, count: 2, note: "It begins." });
    // The history entry was held before the first jump, and a paused film was started.
    expect(holds).toEqual([{ path: FILM, position: 605 }]);
    expect(commands.indexOf("previously_hold")).toBeLessThan(commands.indexOf("seek_absolute"));
    expect(count("set_pause")).toBe(1);
    expect(seeks).toEqual([100]);

    // The seek has not landed: the recap waits, and the poll is its own.
    expect(poll(605)).toBe(true);
    expect(poll(100.2)).toBe(true);
    expect(poll(109.5)).toBe(true);
    expect(seeks).toEqual([100]);
    expect(poll(110.05)).toBe(true);
    expect(seeks).toEqual([100, 400]);
    expect(getPreviouslySnapshot()).toMatchObject({ index: 1, note: "It turns." });

    poll(110.1);
    poll(400.1);
    expect(seeks).toEqual([100, 400]);
    // The last clip ends: back to 605, and the poll stays the recap's until the playhead is there.
    expect(poll(408.02)).toBe(true);
    expect(seeks).toEqual([100, 400, 605]);
    expect(getPreviouslySnapshot().phase).toBe("idle");
    expect(shown.at(-1)).toBe(previouslyText().back);
    expect(count("previously_release")).toBe(0);
    expect(poll(408.1)).toBe(true);
    expect(poll(605.1)).toBe(false);
    expect(count("previously_release")).toBe(1);
    expect(poll(605.3)).toBe(false);
    expect(count("previously_release")).toBe(1);
  });

  test("a playing clip ends on time between two polls", async () => {
    setPreviouslyEnabled(true);
    await startRecap(605);
    poll(100.1, { paused: false });
    // Twenty milliseconds of clip are left; the next poll would come too late.
    poll(109.98, { paused: false });
    expect(seeks).toEqual([100]);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(seeks).toEqual([100, 400]);
  });

  test("a viewer who steers during a recap gets the film back where they are", async () => {
    setPreviouslyEnabled(true);
    await startRecap(605);
    poll(100.5);
    expect(poll(2000)).toBe(false);
    expect(getPreviouslySnapshot().phase).toBe("idle");
    // No jump back, and the history entry follows the viewer again.
    expect(seeks).toEqual([100]);
    expect(count("previously_release")).toBe(1);
    expect(shown).not.toContain(previouslyText().back);
  });

  test("a seek that never lands ends the recap", async () => {
    setPreviouslyEnabled(true);
    await startRecap(605);
    expect(poll(605)).toBe(true);
    now += ARRIVE_TIMEOUT_MS + 1;
    expect(poll(605)).toBe(false);
    expect(getPreviouslySnapshot().phase).toBe("idle");
    expect(count("previously_release")).toBe(1);
  });

  test("asked again while it plays, it skips to where the viewer left off", async () => {
    setPreviouslyEnabled(true);
    await startRecap(605);
    poll(101);
    recapNow();
    expect(seeks).toEqual([100, 605]);
    expect(getPreviouslySnapshot().phase).toBe("idle");
    expect(poll(101.1)).toBe(true);
    expect(poll(605)).toBe(false);
    expect(count("previously_release")).toBe(1);
  });

  test("asked again while it is made, it gives up waiting and a late answer plays nothing", async () => {
    setPreviouslyEnabled(true);
    poll(605);
    recapNow();
    await settle();
    recapNow();
    expect(getPreviouslySnapshot().phase).toBe("idle");
    expect(count("previously_cancel")).toBe(1);
    recapCalls[0].resolve({ moments: CLIPS });
    await settle();
    expect(seeks).toEqual([]);
    expect(holds).toEqual([]);
    expect(getPreviouslySnapshot().phase).toBe("idle");
  });

  test("clips ahead of a viewer who went back meanwhile are not shown", async () => {
    setPreviouslyEnabled(true);
    poll(605);
    recapNow();
    await settle();
    // While the recap was made the viewer went back to 300.
    livePosition = 300;
    recapCalls[0].resolve({ moments: CLIPS });
    await settle();
    expect(getPreviouslySnapshot()).toMatchObject({ phase: "playing", count: 1 });
    expect(holds).toEqual([{ path: FILM, position: 300 }]);
    expect(seeks).toEqual([100]);
  });

  test("it goes by where the player really is, not by a poll that may be a second old", async () => {
    setPreviouslyEnabled(true);
    // Polled early in the film; the viewer then jumped far ahead and asked at once.
    poll(60);
    livePosition = 905;
    recapNow();
    await settle();
    expect(shown).not.toContain(previouslyText().tooEarly);
    expect(recapCalls).toHaveLength(1);
    expect(recapCalls[0].args.until).toBe(905);
    // And the other way round: polled far in, then back at the start.
    recapCalls[0].reject("TaskCancelled");
    await settle();
    shown.length = 0;
    poll(905);
    livePosition = 10;
    recapNow();
    await settle();
    expect(shown.at(-1)).toBe(previouslyText().tooEarly);
    expect(recapCalls).toHaveLength(1);
  });

  test("a film without text subtitles is said to have none", async () => {
    setPreviouslyEnabled(true);
    tracks = [{ id: 1, type: "sub", codec: "hdmv_pgs_subtitle" }];
    poll(605);
    recapNow();
    await settle();
    expect(shown.at(-1)).toBe(previouslyText().noText);
    expect(getPreviouslySnapshot().phase).toBe("idle");
    expect(count("analyze_subtitle_track")).toBe(0);
    expect(count("previously_recap")).toBe(0);
  });

  test("a track that is off is still read, when it is the only text", async () => {
    setPreviouslyEnabled(true);
    tracks = [
      { id: 1, type: "sub", codec: "dvd_subtitle" },
      { id: 4, type: "sub", codec: "ass" },
    ];
    poll(605, { current_sid: "no" });
    recapNow();
    await settle();
    expect(tracksRead).toEqual([4]);
    expect(recapCalls).toHaveLength(1);
  });

  test("what went wrong is said in words, never as a code", async () => {
    setPreviouslyEnabled(true);
    const text = previouslyText();
    for (const [code, words] of [
      ["PreviouslyNoKey", text.failed("PreviouslyNoKey")],
      ["PreviouslyKeyRejected", "SubQ did not accept the key"],
      ["PreviouslyTooLittle", text.tooLittle],
      ["something unforeseen", "The recap could not be made"],
    ]) {
      poll(605);
      recapNow();
      await settle();
      recapCalls.at(-1)?.reject(code);
      await settle();
      expect(shown.at(-1)).toBe(words);
      expect(getPreviouslySnapshot().phase).toBe("idle");
    }
    expect(seeks).toEqual([]);
    // An answer with no clip in it is a failure too.
    await startRecap(605, []);
    expect(shown.at(-1)).toBe(text.failed("PreviouslyBadAnswer"));
  });

  test("another film ends the recap and lets go of the history entry", async () => {
    setPreviouslyEnabled(true);
    await startRecap(605);
    poll(100.5);
    const other = { path: "D:\\other.mkv", position: 0, duration: 5000, paused: false, speed: 1, current_sid: "", has_video: true };
    expect(previouslyOnPoll(other)).toBe(false);
    expect(getPreviouslySnapshot().phase).toBe("idle");
    expect(count("previously_release")).toBe(1);
    expect(seeks).toEqual([100]);
  });

  test("switched off in the middle of a recap, the film goes back first", async () => {
    setPreviouslyEnabled(true);
    await startRecap(605);
    poll(101);
    setPreviouslyEnabled(false);
    expect(seeks).toEqual([100, 605]);
    expect(count("previously_release")).toBe(1);
    expect(getPreviouslySnapshot()).toMatchObject({ enabled: false, phase: "idle", offerAway: null });
    expect(poll(605)).toBe(false);
  });

  test("the interface learns where the key comes from, never the key", async () => {
    refreshKeyState();
    await settle();
    expect(getPreviouslySnapshot().keyState).toBe("saved");
    expect(await saveKey("sk-good-key-123")).toBeNull();
    expect(await saveKey("not a key")).toBe(previouslyText().keyInvalid);
  });
});
