// The up-next rail's pure parts: which run of a long queue it shows, what a
// card says about its film, where the wheel rests, and both languages.
import { describe, expect, mock, test } from "bun:test";
import { stubInvoke } from "./tauri-stub";

stubInvoke(async () => undefined);
mock.module("../src/i18n", () => ({ getEffectiveLocale: () => "en" }));

const { RAIL_BEFORE, RAIL_MAX, cardFacts, centredTop, isUpNextOpen, leftParts, railItems, railTitle, setUpNextOpen, stepCard, toggleUpNext } =
  await import("../src/utils/upNextRail");
const { UP_NEXT_RAIL_TEXT } = await import("../src/utils/upNextRailText");

const item = (index: number, current = false) => ({ index, filename: `D:\\Films\\${index}.mkv`, title: `${index}.mkv`, current });
const queue = (length: number, current: number) => Array.from({ length }, (_, index) => item(index, index === current));

describe("which cards", () => {
  test("a short queue is shown whole, in its own order", () => {
    expect(railItems(queue(5, 2)).map((entry) => entry.index)).toEqual([0, 1, 2, 3, 4]);
    expect(railItems([])).toEqual([]);
  });

  test("a long queue is a run around the playing film", () => {
    const shown = railItems(queue(500, 200));
    expect(shown).toHaveLength(RAIL_MAX);
    expect(shown[0].index).toBe(200 - RAIL_BEFORE);
    expect(shown.some((entry) => entry.current)).toBe(true);
  });

  test("the run stops at the queue's ends", () => {
    expect(railItems(queue(500, 3))[0].index).toBe(0);
    const last = railItems(queue(500, 499));
    expect(last).toHaveLength(RAIL_MAX);
    expect(last.at(-1)?.index).toBe(499);
    // Nothing playing yet: the start of the queue.
    expect(railItems(queue(500, -1))[0].index).toBe(0);
  });

  test("a card is named after its file, without the extension", () => {
    expect(railTitle({ title: "Screen Recording 2026-11-29 152312.mp4", filename: "D:\\x\\y.mp4" })).toBe("Screen Recording 2026-11-29 152312");
    expect(railTitle({ title: "", filename: "D:\\Films\\Part 1.final.mkv" })).toBe("Part 1.final");
  });
});

describe("what a card says", () => {
  test("the playing film: its time left, and how far in it is", () => {
    expect(cardFacts({ live: { position: 30, duration: 120 } })).toEqual({ line: { kind: "left", seconds: 90 }, share: 0.25 });
    // A position past the end (a seek still landing) never draws past the card.
    expect(cardFacts({ live: { position: 130, duration: 120 } })).toEqual({ line: { kind: "left", seconds: 0 }, share: 1 });
    // Before the file reports a length there is nothing to say.
    expect(cardFacts({ live: { position: 0, duration: 0 }, length: 99 })).toEqual({ line: { kind: "none" }, share: 0 });
  });

  test("a film left part-way: the time left from where it stopped", () => {
    const facts = cardFacts({ history: { position: 600, duration: 1500, progress_percent: 40 }, length: 1500 });
    expect(facts.line).toEqual({ kind: "left", seconds: 900 });
    expect(facts.share).toBeCloseTo(0.4, 5);
  });

  test("a watched film says so and draws no line", () => {
    expect(cardFacts({ history: { position: 0, duration: 1500, progress_percent: 100 }, length: 1500 })).toEqual({ line: { kind: "watched" }, share: 0 });
  });

  test("a film not started shows its length, or nothing until that is known", () => {
    expect(cardFacts({ length: 1500 })).toEqual({ line: { kind: "length", seconds: 1500 }, share: 0 });
    expect(cardFacts({ history: { position: 1, duration: 1500, progress_percent: 0.1 }, length: 1500 }).line.kind).toBe("length");
    expect(cardFacts({})).toEqual({ line: { kind: "none" }, share: 0 });
  });

  test("time left is seconds under a minute and whole minutes over it", () => {
    expect(leftParts(8.4)).toEqual({ hours: 0, minutes: 0, seconds: 8 });
    expect(leftParts(1620)).toEqual({ hours: 0, minutes: 27, seconds: 0 });
    expect(leftParts(4920)).toEqual({ hours: 1, minutes: 22, seconds: 0 });
    // 59 m 40 s rounds up to the hour, never to "60m".
    expect(leftParts(3580)).toEqual({ hours: 1, minutes: 0, seconds: 0 });
    expect(leftParts(-5)).toEqual({ hours: 0, minutes: 0, seconds: 0 });
  });
});

describe("where the wheel rests", () => {
  test("a card is put at the middle of the rail", () => {
    // A 180 px card 1000 px down a 600 px rail: 210 px of rail above it.
    expect(centredTop(1000, 180, 600)).toBe(790);
    expect(centredTop(50, 180, 600)).toBe(0);
  });

  test("arrow keys step one card and stop at the ends", () => {
    expect(stepCard(2, 5, 1)).toBe(3);
    expect(stepCard(4, 5, 1)).toBe(4);
    expect(stepCard(0, 5, -1)).toBe(0);
    // Focus was not on a card: the first going down, the last going up.
    expect(stepCard(-1, 5, 1)).toBe(0);
    expect(stepCard(-1, 5, -1)).toBe(4);
    expect(stepCard(-1, 0, 1)).toBe(-1);
  });
});

describe("up or not", () => {
  test("the rail starts down and the button turns it over", () => {
    expect(isUpNextOpen()).toBe(false);
    toggleUpNext();
    expect(isUpNextOpen()).toBe(true);
    setUpNextOpen(false);
    expect(isUpNextOpen()).toBe(false);
  });
});

describe("wording", () => {
  test("English and Russian carry the same wording keys", () => {
    expect(Object.keys(UP_NEXT_RAIL_TEXT.ru).sort()).toEqual(Object.keys(UP_NEXT_RAIL_TEXT.en).sort());
    expect(UP_NEXT_RAIL_TEXT.ru.play("x")).toContain("x");
    expect(UP_NEXT_RAIL_TEXT.ru.playing("x")).toContain("x");
  });

  test("time left reads as a person would say it", () => {
    const { left } = UP_NEXT_RAIL_TEXT.en;
    expect(left(8)).toBe("8s left");
    expect(left(1620)).toBe("27m left");
    expect(left(4920)).toBe("1h 22m left");
    expect(left(7200)).toBe("2h left");
    expect(UP_NEXT_RAIL_TEXT.ru.left(4920)).toBe("Осталось 1 ч 22 мин");
  });
});
