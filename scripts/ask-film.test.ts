// Ask the film: what is sent with a question, what is shown for an answer,
// and how the viewer is taken to the places it points to and back.
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { stubInvoke } from "./tauri-stub";

interface Line {
  start: number;
  end: number;
  text: string;
}

interface Place {
  at: number;
  note: string;
  quote: string;
}

interface AskCall {
  args: { question: string; until: number | null; language: string; lines: Line[]; path?: unknown };
  resolve: (reply: { answer: string; places: Place[] }) => void;
  reject: (error: string) => void;
}

/** What the backend would say; each test sets what it needs. */
let film: { path: string; position: number; current_sid: string } | null = null;
let tracks: { id: number; type: string; codec: string }[] = [];
let trackLines: Line[] = [];
let keyState = "saved";

/** Every command that reached the backend, oldest first. */
const commands: string[] = [];
const askCalls: AskCall[] = [];
const seeks: number[] = [];
const tracksRead: number[] = [];

stubInvoke((command: string, args?: Record<string, unknown>) => {
  commands.push(command);
  switch (command) {
    case "get_playback_state":
      return film ? Promise.resolve(film) : Promise.reject("no player");
    case "get_tracks":
      return Promise.resolve(tracks);
    case "analyze_subtitle_track":
      tracksRead.push(Number(args?.trackId));
      return Promise.resolve(trackLines);
    case "ask_film":
      return new Promise((resolve, reject) => {
        askCalls.push({ args: args as AskCall["args"], resolve, reject });
      });
    case "seek_absolute":
      seeks.push(Number(args?.seconds));
      return Promise.resolve(undefined);
    case "subq_key_state":
      return Promise.resolve(keyState);
    case "subq_set_key":
      return String(args?.key).includes(" ") ? Promise.reject("SubqKeyInvalid") : Promise.resolve(undefined);
    default:
      return Promise.resolve(undefined);
  }
});
mock.module("../src/i18n", () => ({ getEffectiveLocale: () => "en" }));

const { MAX_QUESTION_CHARS, canAsk, cleanQuestion, linesToAsk } = await import("../src/utils/askFilmPlan");
const { askFilm, cancelAsk, getAskFilmSnapshot, goBack, goToPlace, setAskWhole, syncAskFilm } = await import("../src/utils/askFilm");
const { askFilmText } = await import("../src/utils/askFilmText");
const { canOpenAskFilmPanel, isAskFilmPanelOpen, mountAskFilmPanelHost, setAskFilmPanelOpen, toggleAskFilmPanel } = await import(
  "../src/utils/askFilmPanel"
);
const { getSubqKeyState, refreshSubqKeyState, saveSubqKey } = await import("../src/utils/subqKey");
const { subqText } = await import("../src/utils/subqText");
const { MENU_ADDITIONS, withAdditions } = await import("../src/utils/menuAdditions");
const { DEFAULT_LAYOUT } = await import("../src/utils/contextMenuLayout");
const { isMenuItemId } = await import("../src/utils/contextMenuRegistry");
const { DEFAULT_HOTKEYS } = await import("../src/utils/hotkeyUtils");
const { HUD_MENUS, HUD_PANELS } = await import("../src/utils/hudIdle");

describe("what counts as a question", () => {
  test("it is sent as one line, without spaces around it", () => {
    expect(cleanQuestion("  Who\n took   the key? ")).toBe("Who took the key?");
    expect(cleanQuestion("x".repeat(MAX_QUESTION_CHARS + 50))).toHaveLength(MAX_QUESTION_CHARS);
  });

  test("a few letters at least", () => {
    expect(canAsk("Who?")).toBe(true);
    expect(canAsk(" ?  ")).toBe(false);
    expect(canAsk("")).toBe(false);
  });
});

describe("which lines go with it", () => {
  const lines: Line[] = [
    { start: 10, end: 13, text: "Early" },
    { start: 98, end: 101, text: "Still on screen" },
    { start: 200, end: 203, text: "The butler did it" },
    { start: 300, end: 303, text: "  " },
  ];

  test("only those that had left the screen by the viewer's position", () => {
    expect(linesToAsk(lines, 100)).toEqual([{ start: 10, end: 13, text: "Early" }]);
  });

  test("all of them when the whole film is asked about", () => {
    expect(linesToAsk(lines, null).map((line) => line.text)).toEqual(["Early", "Still on screen", "The butler did it"]);
  });
});

describe("its place in the interface", () => {
  test("the menu entry is known and sits after Previously", () => {
    expect(isMenuItemId("ask_film")).toBe(true);
    const ids = DEFAULT_LAYOUT.filter((entry) => entry.type === "item").map((entry) => entry.id);
    expect(ids.indexOf("ask_film")).toBe(ids.indexOf("previously") + 1);
  });

  test("a menu arranged before the feature existed is offered the entry once", () => {
    expect(MENU_ADDITIONS.some((addition) => addition.id === "ask_film" && addition.after === "previously")).toBe(true);
    const saved = [
      { type: "item", id: "ghosts" },
      { type: "item", id: "settings" },
    ] as typeof DEFAULT_LAYOUT;
    const offered = withAdditions(saved, () => false)
      .filter((entry) => entry.type === "item")
      .map((entry) => entry.id);
    expect(offered.slice(0, 4)).toEqual(["ghosts", "oracle", "previously", "ask_film"]);
    expect(offered.at(-1)).toBe("settings");
    expect(withAdditions(saved, () => true)).toEqual(saved);
  });

  test("its key is not taken by another action", () => {
    expect(DEFAULT_HOTKEYS.askFilm).toEqual(["Shift+KeyA"]);
    const others = Object.entries(DEFAULT_HOTKEYS).filter(([action]) => action !== "askFilm");
    expect(others.some(([, keys]) => keys.includes("Shift+KeyA"))).toBe(false);
  });

  test("its panel holds the HUD up, so typing does not close it", () => {
    expect(HUD_PANELS.split(", ")).toContain(".bar-panel--held");
    expect(HUD_MENUS.split(", ")).not.toContain(".bar-panel--held");
  });

  test("the panel opens only where there is a control bar", () => {
    setAskFilmPanelOpen(false);
    expect(canOpenAskFilmPanel()).toBe(false);
    toggleAskFilmPanel();
    expect(isAskFilmPanelOpen()).toBe(false);
    const leave = mountAskFilmPanelHost();
    toggleAskFilmPanel();
    expect(isAskFilmPanelOpen()).toBe(true);
    toggleAskFilmPanel();
    expect(isAskFilmPanelOpen()).toBe(false);
    toggleAskFilmPanel();
    // The bar goes (mini player): the panel goes with it.
    leave();
    expect(isAskFilmPanelOpen()).toBe(false);
  });
});

describe("the controller", () => {
  const FILM = "C:\\Films\\film.mkv";
  const globals = globalThis as { window?: unknown };
  const hadWindow = "window" in globals;
  const realWindow = globals.window;
  const events: string[] = [];

  /** Lets every settled promise run its handlers. */
  const settle = async () => {
    for (let round = 0; round < 3; round++) {
      for (let turn = 0; turn < 8; turn++) await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };
  const count = (command: string) => commands.filter((name) => name === command).length;
  const story = (): Line[] =>
    Array.from({ length: 40 }, (_, index) => ({ start: 30 + index * 30, end: 33 + index * 30, text: `Line ${index + 1}` }));
  const PLACES: Place[] = [
    { at: 119.6, note: "She takes it", quote: "Line 4" },
    { at: 419.6, note: "He finds out", quote: "Line 14" },
  ];
  const at = (position: number, path = FILM) => {
    film = { path, position, current_sid: "1" };
  };
  /** Asks at `position` and answers with `places`. */
  const answered = async (position: number, places: Place[] = PLACES) => {
    at(position);
    askFilm("Who took the key?");
    await settle();
    askCalls.at(-1)?.resolve({ answer: "She did, at night.", places });
    await settle();
  };

  beforeAll(() => {
    // The controller sets timers and sends events through `window`; there is no browser here.
    globals.window = {
      setTimeout,
      clearTimeout,
      dispatchEvent: (event: Event) => {
        events.push(event.type);
        return true;
      },
    };
  });

  afterAll(() => {
    if (hadWindow) globals.window = realWindow;
    else delete globals.window;
  });

  beforeEach(async () => {
    // Opening another film is how a question is forgotten.
    at(0, "C:\\Films\\cleared.mkv");
    askFilm("Clear the board");
    await settle();
    askCalls.at(-1)?.resolve({ answer: "Cleared.", places: [] });
    await settle();
    at(0, "C:\\Films\\nothing.mkv");
    await syncAskFilm();
    commands.length = 0;
    askCalls.length = 0;
    seeks.length = 0;
    tracksRead.length = 0;
    events.length = 0;
    tracks = [{ id: 1, type: "sub", codec: "subrip" }];
    trackLines = story();
    at(605);
  });

  test("a question goes out with the lines before the viewer's position, and nothing about the file", async () => {
    askFilm("  Who took\n the key? ");
    expect(getAskFilmSnapshot()).toMatchObject({ phase: "asking", question: "Who took the key?" });
    await settle();
    expect(askCalls).toHaveLength(1);
    const sent = askCalls[0].args;
    expect(sent.question).toBe("Who took the key?");
    expect(sent.until).toBe(605);
    expect(sent.language).toBe("en");
    // Line 19 ends at 573, line 20 at 603, line 21 at 633.
    expect(sent.lines).toHaveLength(20);
    expect(sent.lines.at(-1)?.text).toBe("Line 20");
    expect(Object.keys(sent).sort()).toEqual(["language", "lines", "question", "until"]);
    expect(JSON.stringify(sent)).not.toContain("film.mkv");

    askCalls[0].resolve({ answer: "She did, at night.", places: PLACES });
    await settle();
    expect(getAskFilmSnapshot()).toMatchObject({
      phase: "answered",
      question: "Who took the key?",
      answer: "She did, at night.",
      places: PLACES,
      until: 605,
      cameFrom: null,
    });
  });

  test("the whole film is read only when the viewer asks for that, and only for this film", async () => {
    expect(getAskFilmSnapshot().whole).toBe(false);
    setAskWhole(true);
    await answered(605);
    expect(askCalls[0].args.until).toBeNull();
    expect(askCalls[0].args.lines).toHaveLength(40);
    expect(getAskFilmSnapshot()).toMatchObject({ phase: "answered", until: null, whole: true });

    // Another film: the choice to be told everything is not carried over.
    at(10, "D:\\other.mkv");
    await syncAskFilm();
    expect(getAskFilmSnapshot()).toMatchObject({ phase: "idle", question: "", answer: "", places: [], whole: false });
  });

  test("the subtitle track on screen is read, or the first with text", async () => {
    tracks = [
      { id: 1, type: "sub", codec: "hdmv_pgs_subtitle" },
      { id: 3, type: "sub", codec: "ass" },
      { id: 4, type: "sub", codec: "subrip" },
    ];
    film = { path: FILM, position: 605, current_sid: "4" };
    askFilm("Who took the key?");
    await settle();
    film = { path: FILM, position: 605, current_sid: "no" };
    cancelAsk();
    askFilm("Who took the key?");
    await settle();
    expect(tracksRead).toEqual([4, 3]);
  });

  test("nothing is sent without a film, a question or subtitles with text", async () => {
    const text = askFilmText();
    askFilm(" ? ");
    expect(getAskFilmSnapshot()).toMatchObject({ phase: "failed", problem: text.noQuestion });

    film = null;
    askFilm("Who took the key?");
    await settle();
    expect(getAskFilmSnapshot()).toMatchObject({ phase: "failed", problem: text.noFilm });

    at(605);
    tracks = [{ id: 1, type: "sub", codec: "dvd_subtitle" }];
    askFilm("Who took the key?");
    await settle();
    expect(getAskFilmSnapshot()).toMatchObject({ phase: "failed", problem: text.noText });

    tracks = [{ id: 1, type: "sub", codec: "subrip" }];
    trackLines = [];
    askFilm("Who took the key?");
    await settle();
    expect(getAskFilmSnapshot()).toMatchObject({ phase: "failed", problem: text.noText });
    expect(count("ask_film")).toBe(0);
  });

  test("what went wrong is said in words, never as a code", async () => {
    const text = askFilmText();
    for (const [code, words] of [
      ["SubqNoKey", "Ask the film needs a SubQ key: add one below"],
      ["SubqKeyRejected", "SubQ did not accept the key"],
      ["SubqBadAnswer", "SubQ gave no answer that could be used, try asking another way"],
      ["AskTooLittle", text.tooLittle],
      ["AskNoQuestion", text.noQuestion],
      ["something unforeseen", "The question could not be answered"],
    ]) {
      askFilm("Who took the key?");
      await settle();
      askCalls.at(-1)?.reject(code);
      await settle();
      expect(getAskFilmSnapshot()).toMatchObject({ phase: "failed", problem: words, question: "Who took the key?" });
    }
  });

  test("one question at a time, and a wait the viewer gave up is not answered", async () => {
    askFilm("Who took the key?");
    askFilm("And another thing?");
    await settle();
    expect(askCalls).toHaveLength(1);
    expect(getAskFilmSnapshot().question).toBe("Who took the key?");

    cancelAsk();
    expect(getAskFilmSnapshot()).toMatchObject({ phase: "idle", question: "Who took the key?" });
    expect(count("ask_film_cancel")).toBe(1);
    askCalls[0].resolve({ answer: "Too late.", places: PLACES });
    await settle();
    expect(getAskFilmSnapshot()).toMatchObject({ phase: "idle", answer: "", places: [] });
  });

  test("a place takes the viewer there, and one press brings them back", async () => {
    await answered(605);
    at(612);
    await goToPlace(getAskFilmSnapshot().places[1]);
    expect(seeks).toEqual([419.6]);
    expect(getAskFilmSnapshot().cameFrom).toBe(612);
    expect(events).toContain("l-mpv-force-poll");

    // A second place does not move where "back" leads.
    at(425);
    await goToPlace(getAskFilmSnapshot().places[0]);
    expect(seeks).toEqual([419.6, 119.6]);
    expect(getAskFilmSnapshot().cameFrom).toBe(612);

    at(125);
    await goBack();
    expect(seeks).toEqual([419.6, 119.6, 612]);
    expect(getAskFilmSnapshot().cameFrom).toBeNull();
    await goBack();
    expect(seeks).toHaveLength(3);
  });

  test("after a jump back, the next question still reads up to where the viewer came from", async () => {
    await answered(605);
    await goToPlace(getAskFilmSnapshot().places[0]);
    at(125);
    askFilm("And who saw her?");
    await settle();
    expect(askCalls.at(-1)?.args.until).toBe(605);
    expect(askCalls.at(-1)?.args.lines).toHaveLength(20);
    expect(getAskFilmSnapshot().cameFrom).toBe(605);
  });

  test("the way back is no longer offered once the viewer has passed it", async () => {
    await answered(605);
    await goToPlace(getAskFilmSnapshot().places[0]);
    expect(getAskFilmSnapshot().cameFrom).toBe(605);
    // They watched on from the place, past where they had been.
    await answered(900);
    expect(getAskFilmSnapshot().cameFrom).toBeNull();
    expect(askCalls.at(-1)?.args.until).toBe(900);
  });

  test("places are never jumps into another film", async () => {
    await answered(605);
    const place = getAskFilmSnapshot().places[0];
    at(50, "D:\\other.mkv");
    await goToPlace(place);
    expect(seeks).toEqual([]);
    expect(getAskFilmSnapshot()).toMatchObject({ phase: "idle", answer: "", places: [], cameFrom: null });

    // A place that is not one of the answer on screen is not a place.
    await answered(605);
    await goToPlace({ ...place });
    expect(seeks).toEqual([]);
  });

  test("the answer stays while the same film is open", async () => {
    await answered(605);
    at(700);
    await syncAskFilm();
    expect(getAskFilmSnapshot()).toMatchObject({ phase: "answered", answer: "She did, at night." });
  });
});

describe("the key", () => {
  const settle = async () => {
    for (let turn = 0; turn < 8; turn++) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };

  test("the interface learns where it comes from, never the key", async () => {
    keyState = "saved";
    refreshSubqKeyState();
    await settle();
    expect(getSubqKeyState()).toBe("saved");
    keyState = "something else";
    refreshSubqKeyState();
    await settle();
    expect(getSubqKeyState()).toBe("none");
  });

  test("a key that cannot be stored is said in words", async () => {
    expect(await saveSubqKey("sk-good-key-123")).toBeNull();
    expect(await saveSubqKey("not a key")).toBe(subqText().keyInvalid);
  });
});
