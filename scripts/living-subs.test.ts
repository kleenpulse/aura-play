import { describe, expect, test } from "bun:test";
import {
  MAX_SCALE,
  MIN_SCALE,
  activeAt,
  buildCues,
  classifyLine,
  estimatePosition,
  hasOwnLayout,
  lineLoudness,
  nextChange,
  peakLoudness,
  scaleFor,
  sideOf,
  type SubLine,
} from "../src/utils/livingSubsPlan";

const WINDOW = 0.25;
/** A level (half-decibel steps) for every quarter second of `seconds`. */
const flat = (seconds: number, level: number) => new Array(Math.round(seconds / WINDOW)).fill(level);
const line = (start: number, end: number, text: string, extra: Partial<SubLine> = {}): SubLine => ({
  start,
  end,
  text,
  ...extra,
});

describe("what a line is", () => {
  test("plain talk is speech with no speaker", () => {
    expect(classifyLine("I know what you did.")).toEqual({ kind: "speech", speaker: "", text: "I know what you did." });
  });

  test("a line wholly in brackets is a sound", () => {
    expect(classifyLine("[door slams]").kind).toBe("sound");
    expect(classifyLine("(glass breaks)").kind).toBe("sound");
    expect(classifyLine("- [sighs]").kind).toBe("sound");
    expect(classifyLine("[THUNDER]\n[RAIN]").kind).toBe("sound");
  });

  test("a bracket inside talk is still speech", () => {
    expect(classifyLine("[sighs] I know.").kind).toBe("speech");
    expect(classifyLine("Wait (for me)!").kind).toBe("speech");
  });

  test("music marks make music", () => {
    expect(classifyLine("♪ We'll meet again ♪").kind).toBe("music");
    expect(classifyLine("# Don't know where #").kind).toBe("music");
    expect(classifyLine("That's #1 on my list.").kind).toBe("speech");
  });

  test("a name in capitals before a colon is the speaker", () => {
    expect(classifyLine("JOHN: Come in.")).toEqual({ kind: "speech", speaker: "JOHN", text: "Come in." });
    expect(classifyLine("- MR. SMITH: Sit down.").speaker).toBe("MR. SMITH");
    expect(classifyLine("ДОКТОР: Проходите.").speaker).toBe("ДОКТОР");
  });

  test("ordinary words before a colon are not a speaker", () => {
    expect(classifyLine("Note: the door is open.").speaker).toBe("");
    expect(classifyLine("He said: no.").speaker).toBe("");
    expect(classifyLine("A: yes").speaker).toBe("");
  });

  test("the track's own speaker field wins", () => {
    expect(classifyLine("Come in.", " Mary ").speaker).toBe("Mary");
    expect(classifyLine("JOHN: Come in.", "Mary")).toEqual({ kind: "speech", speaker: "Mary", text: "Come in." });
  });
});

describe("tracks that lay out their own lines", () => {
  test("a plain track is taken over", () => {
    expect(hasOwnLayout([line(0, 1, "a"), line(1, 2, "b", { position: "an8" })])).toBe(false);
  });

  test("signs and karaoke are left to the player", () => {
    const placed = Array.from({ length: 5 }, (_, i) => line(i, i + 1, "sign", { position: "\\pos(100,200)" }));
    const plain = Array.from({ length: 40 }, (_, i) => line(i, i + 1, "talk"));
    expect(hasOwnLayout([...plain, ...placed])).toBe(true);
    expect(hasOwnLayout([...plain, ...placed.slice(0, 2)])).toBe(false);
    const sung = Array.from({ length: 4 }, (_, i) => line(i, i + 1, "la", { effect: "Karaoke" }));
    expect(hasOwnLayout([...plain, ...sung])).toBe(true);
  });
});

describe("size from loudness", () => {
  test("near the usual level a line keeps its size", () => {
    expect(scaleFor(0)).toBe(1);
    expect(scaleFor(2)).toBe(1);
    expect(scaleFor(-2)).toBe(1);
  });

  test("a shout grows and a whisper shrinks, up to a limit", () => {
    expect(scaleFor(7)).toBe(1.2);
    expect(scaleFor(12)).toBe(MAX_SCALE);
    expect(scaleFor(40)).toBe(MAX_SCALE);
    expect(scaleFor(-7)).toBe(0.88);
    expect(scaleFor(-12)).toBe(MIN_SCALE);
    expect(scaleFor(-60)).toBe(MIN_SCALE);
    expect(scaleFor(Number.NaN)).toBe(1);
  });

  test("a line is as loud as its louder half", () => {
    const levels = [...flat(1, 100), ...flat(1, 140)];
    expect(lineLoudness({ levels, windowSec: WINDOW }, 0, 2)).toBe(140);
    expect(lineLoudness({ levels, windowSec: WINDOW }, 0, 1)).toBe(100);
    expect(lineLoudness({ levels, windowSec: WINDOW }, 50, 51)).toBeNull();
  });

  test("lines are sized against the film's usual speaking level", () => {
    // Usual talk at level 120 (-30 dB), a whisper 12 dB down, a shout 12 dB up.
    const levels = [...flat(8, 120), ...flat(2, 96), ...flat(2, 144)];
    const lines = [
      line(0, 2, "one"),
      line(2, 4, "two"),
      line(4, 6, "three"),
      line(6, 8, "four"),
      line(8, 10, "whisper"),
      line(10, 12, "SHOUT"),
    ];
    const cues = buildCues(lines, { levels, windowSec: WINDOW }, null);
    expect(cues.map((cue) => cue.scale)).toEqual([1, 1, 1, 1, MIN_SCALE, MAX_SCALE]);
  });

  test("a sound is as loud as its loudest moment", () => {
    // Talk at level 120, then a bang 12 dB above it for half a second and silence after.
    const levels = [...flat(8, 120), ...flat(0.5, 144), ...flat(1.5, 0)];
    expect(peakLoudness({ levels, windowSec: WINDOW }, 8, 10)).toBe(144);
    expect(peakLoudness({ levels, windowSec: WINDOW }, 50, 51)).toBeNull();
    const lines = [line(0, 2, "one"), line(2, 4, "two"), line(4, 6, "three"), line(6, 8, "four"), line(8, 10, "[door slams]")];
    const cues = buildCues(lines, { levels, windowSec: WINDOW }, null);
    expect(cues[4].kind).toBe("sound");
    expect(cues[4].scale).toBe(MAX_SCALE);
  });

  test("too few lines, or no loudness, leaves every line plain", () => {
    const lines = [line(0, 2, "one"), line(2, 4, "two")];
    expect(buildCues(lines, { levels: [...flat(2, 100), ...flat(2, 160)], windowSec: WINDOW }, null).map((c) => c.scale)).toEqual([1, 1]);
    expect(buildCues(lines, null, null).map((c) => c.scale)).toEqual([1, 1]);
  });
});

describe("the side of a sound", () => {
  test("a steady lean gives the side", () => {
    expect(sideOf({ sides: flat(2, -60), windowSec: WINDOW }, null, 0, 2)).toBe(-1);
    expect(sideOf({ sides: flat(2, 60), windowSec: WINDOW }, null, 0, 2)).toBe(1);
    expect(sideOf({ sides: flat(2, 10), windowSec: WINDOW }, null, 0, 2)).toBe(0);
  });

  test("only the loud part of the sound counts", () => {
    // A bang on the right for half a second, then two quiet seconds in the middle.
    const sides = [...flat(0.5, 90), ...flat(2, 0)];
    const levels = [...flat(0.5, 150), ...flat(2, 60)];
    expect(sideOf({ sides, windowSec: WINDOW }, null, 0, 2.5)).toBe(0);
    expect(sideOf({ sides, windowSec: WINDOW }, { levels, windowSec: WINDOW }, 0, 2.5)).toBe(1);
  });

  test("past the end of the film there is no side", () => {
    expect(sideOf({ sides: flat(1, 90), windowSec: WINDOW }, null, 30, 31)).toBe(0);
  });

  test("sounds get a side, speech stays in the middle", () => {
    const sides = { sides: flat(4, -80), windowSec: WINDOW };
    const cues = buildCues([line(0, 2, "[door slams]"), line(2, 4, "Who's there?")], null, sides);
    expect(cues.map((cue) => [cue.kind, cue.side])).toEqual([
      ["sound", -1],
      ["speech", 0],
    ]);
  });
});

describe("speakers", () => {
  test("each speaker keeps one number through the film", () => {
    const cues = buildCues(
      [
        line(0, 1, "JOHN: Hello."),
        line(1, 2, "MARY: Hello."),
        line(2, 3, "Nobody named."),
        line(3, 4, "John: not capitals, so not a name"),
        line(4, 5, "JOHN: Again."),
        line(5, 6, "Hi.", { actor: "mary" }),
      ],
      null,
      null,
    );
    expect(cues.map((cue) => cue.voice)).toEqual([0, 1, -1, -1, 0, 1]);
    expect(cues[0].text).toBe("Hello.");
  });

  test("a name is shown when the speaker changes or returns after a while", () => {
    const cues = buildCues(
      [
        line(0, 2, "JOHN: One."),
        line(2, 4, "JOHN: Two."),
        line(4, 6, "MARY: Three."),
        line(6, 7, "[door slams]"),
        line(7, 9, "MARY: Four."),
        line(30, 32, "MARY: Much later."),
        line(32, 34, "Nobody named."),
      ],
      null,
      null,
    );
    expect(cues.map((cue) => cue.showName)).toEqual([true, false, true, false, false, true, false]);
  });
});

describe("what is on screen", () => {
  const cues = buildCues(
    [line(5, 7, "second"), line(1, 3, "first"), line(6, 8, "[rain]"), line(10, 10, "empty"), line(12, 13, "  ")],
    null,
    null,
  );

  test("cues are in starting order and broken lines are dropped", () => {
    expect(cues.map((cue) => cue.text)).toEqual(["first", "second", "[rain]"]);
    expect(cues.map((cue) => cue.id)).toEqual([0, 1, 2]);
  });

  test("a cue shows from its start up to its end", () => {
    expect(activeAt(cues, 0.5)).toEqual([]);
    expect(activeAt(cues, 1).map((cue) => cue.text)).toEqual(["first"]);
    expect(activeAt(cues, 3)).toEqual([]);
    expect(activeAt(cues, 6.5).map((cue) => cue.text)).toEqual(["second", "[rain]"]);
    expect(activeAt(cues, 7.5).map((cue) => cue.text)).toEqual(["[rain]"]);
    expect(activeAt(cues, 99)).toEqual([]);
  });

  test("the next change is the nearest start or end", () => {
    expect(nextChange(cues, 0)).toBe(1);
    expect(nextChange(cues, 2)).toBe(3);
    expect(nextChange(cues, 4)).toBe(5);
    expect(nextChange(cues, 5.5)).toBe(6);
    expect(nextChange(cues, 6.5)).toBe(7);
    expect(nextChange(cues, 9)).toBeNull();
  });

  test("a line the track puts at the top is marked", () => {
    expect(buildCues([line(0, 1, "above", { position: "an8" })], null, null)[0].top).toBe(true);
    expect(buildCues([line(0, 1, "below", { position: "an2" })], null, null)[0].top).toBe(false);
  });
});

describe("the clock between two readings", () => {
  test("it runs on at the film's speed", () => {
    expect(estimatePosition({ position: 10, at: 1000, speed: 1, paused: false }, 1050)).toBeCloseTo(10.05);
    expect(estimatePosition({ position: 10, at: 1000, speed: 2, paused: false }, 1050)).toBeCloseTo(10.1);
  });

  test("it stands still while paused and never runs far ahead", () => {
    expect(estimatePosition({ position: 10, at: 1000, speed: 1, paused: true }, 5000)).toBe(10);
    expect(estimatePosition({ position: 10, at: 1000, speed: 1, paused: false }, 60000)).toBe(11.5);
    expect(estimatePosition({ position: 10, at: 1000, speed: 1, paused: false }, 900)).toBe(10);
  });
});
