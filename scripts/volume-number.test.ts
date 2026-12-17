// The big volume number: its spring kick and pose
// (src/components/player/volume-indicator/numberMotion.ts) and the settings
// that choose it (src/utils/volumeFeedback.ts), including settings saved
// before the indicator had a style.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { spring, SPRINGS, stepSpring } from "../src/components/motion/springs";
import {
  NUMBER_ENTER_STRETCH,
  kickSpeed,
  numberPose,
  numberText,
  restScale,
} from "../src/components/player/volume-indicator/numberMotion";
import {
  VOLUME_FEEDBACK_EVENT,
  VOLUME_INDICATOR_CORNER_KEY,
  VOLUME_INDICATOR_STORAGE_KEY,
  VOLUME_INDICATOR_STYLE_KEY,
  getVolumeIndicatorCorner,
  getVolumeIndicatorStyle,
  isVolumeIndicatorEnabled,
  setVolumeIndicatorCorner,
  setVolumeIndicatorEnabled,
  setVolumeIndicatorStyle,
  triggerVolumeFeedback,
} from "../src/utils/volumeFeedback";

describe("the number's spring", () => {
  test("louder kicks it bigger, quieter kicks it smaller, no change leaves it alone", () => {
    expect(kickSpeed(0, 5)).toBeGreaterThan(0);
    expect(kickSpeed(0, -5)).toBe(-kickSpeed(0, 5));
    expect(kickSpeed(1.25, 0)).toBe(1.25);
  });

  test("a bigger step kicks harder", () => {
    expect(kickSpeed(0, 100)).toBeGreaterThan(kickSpeed(0, 5));
  });

  test("fast steps add up, but only to a limit", () => {
    let speed = 0;
    const speeds: number[] = [];
    for (let i = 0; i < 12; i++) speeds.push((speed = kickSpeed(speed, 5)));
    expect(speeds[1]).toBeGreaterThan(speeds[0]);
    expect(speeds[11]).toBe(speeds[10]);
    expect(speeds[11]).toBeLessThan(10);
  });

  test("one step overshoots, swings back past rest and settles while the number is still shown", () => {
    const s = spring();
    s.v = kickSpeed(0, 5);
    let peak = 0;
    let trough = 0;
    let settledAt = -1;
    for (let frame = 0; frame < 240; frame++) {
      const moving = stepSpring(s, 0, SPRINGS.volumeKick, 1 / 60);
      peak = Math.max(peak, s.x);
      trough = Math.min(trough, s.x);
      if (!moving && settledAt < 0) settledAt = frame;
    }
    expect(peak).toBeGreaterThan(0.08);
    expect(peak).toBeLessThan(0.25);
    expect(trough).toBeLessThan(-0.02);
    expect(settledAt).toBeGreaterThan(0);
    // After the 0.9 s the number stays up, what is left of the bounce is too small to see.
    const late = spring();
    late.v = kickSpeed(0, 5);
    for (let frame = 0; frame < 54; frame++) stepSpring(late, 0, SPRINGS.volumeKick, 1 / 60);
    expect(Math.abs(late.x)).toBeLessThan(0.01);
  });

  test("it starts squashed, so it springs into place", () => {
    const start = numberPose(NUMBER_ENTER_STRETCH, 50);
    const rest = numberPose(0, 50);
    expect(start.x).toBeLessThan(rest.x);
    expect(start.y).toBeLessThan(start.x);
  });
});

describe("the number's pose", () => {
  test("at rest it is the same in both directions and grows with the volume", () => {
    expect(numberPose(0, 40)).toEqual({ x: restScale(40), y: restScale(40) });
    expect(restScale(100)).toBeGreaterThan(restScale(20));
    expect(restScale(500)).toBe(restScale(150));
    expect(restScale(-10)).toBe(restScale(0));
  });

  test("height moves further than width", () => {
    const up = numberPose(0.2, 50);
    expect(up.y).toBeGreaterThan(up.x);
    expect(up.x).toBeGreaterThan(restScale(50));
  });

  test("a 1 is drawn as a plain bar, the capital I, and other digits are left alone", () => {
    expect(numberText(125)).toBe("I25");
    expect(numberText(110.6)).toBe("III");
    expect(numberText(0)).toBe("0");
    expect(numberText(94.5)).toBe("95");
  });

  test("a hard squash never turns it inside out", () => {
    const pose = numberPose(-5, 50);
    expect(pose.x).toBeGreaterThan(0);
    expect(pose.y).toBeGreaterThan(0);
  });
});

describe("the settings that choose it", () => {
  const globals = globalThis as Record<string, unknown>;
  const before = { localStorage: globals.localStorage, window: globals.window };
  const store = new Map<string, string>();
  const events: Event[] = [];

  // Stand-ins for the browser, put back afterwards so no other test file sees them.
  beforeAll(() => {
    globals.localStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    };
    globals.window = { dispatchEvent: (event: Event) => events.push(event) > 0 };
  });

  beforeEach(() => {
    store.clear();
    events.length = 0;
  });

  afterAll(() => {
    globals.localStorage = before.localStorage;
    globals.window = before.window;
  });

  test("with nothing saved: on, the big number, top right", () => {
    expect(isVolumeIndicatorEnabled()).toBe(true);
    expect(getVolumeIndicatorStyle()).toBe("number");
    expect(getVolumeIndicatorCorner()).toBe("top-right");
  });

  test("an old 'off' with no style is the old default: it becomes the number, on", () => {
    store.set(VOLUME_INDICATOR_STORAGE_KEY, "false");
    store.set("l-mpv-volume-osd", "false");
    expect(isVolumeIndicatorEnabled()).toBe(true);
    expect(getVolumeIndicatorStyle()).toBe("number");
  });

  test("an old indicator that was switched on keeps its look", () => {
    store.set(VOLUME_INDICATOR_STORAGE_KEY, "true");
    expect(getVolumeIndicatorStyle()).toBe("ruler");
    store.set("l-mpv-volume-osd", "true");
    expect(getVolumeIndicatorStyle()).toBe("card");
    expect(isVolumeIndicatorEnabled()).toBe(true);
  });

  test("switching it off stays off, and remembers the style", () => {
    setVolumeIndicatorEnabled(false);
    expect(isVolumeIndicatorEnabled()).toBe(false);
    expect(store.get(VOLUME_INDICATOR_STYLE_KEY)).toBe("number");
    setVolumeIndicatorEnabled(true);
    expect(getVolumeIndicatorStyle()).toBe("number");
  });

  test("choosing a style does not switch the indicator on or off", () => {
    setVolumeIndicatorStyle("ruler");
    expect(isVolumeIndicatorEnabled()).toBe(true);
    setVolumeIndicatorEnabled(false);
    setVolumeIndicatorStyle("card");
    expect(isVolumeIndicatorEnabled()).toBe(false);
    expect(getVolumeIndicatorStyle()).toBe("card");
  });

  test("the corner is saved, and a value it does not know falls back to top right", () => {
    setVolumeIndicatorCorner("top-left");
    expect(getVolumeIndicatorCorner()).toBe("top-left");
    store.set(VOLUME_INDICATOR_CORNER_KEY, "bottom-middle");
    expect(getVolumeIndicatorCorner()).toBe("top-right");
  });

  test("every change tells the app the settings changed", () => {
    setVolumeIndicatorStyle("ruler");
    setVolumeIndicatorCorner("top-left");
    setVolumeIndicatorEnabled(false);
    expect(events.map((event) => event.type)).toEqual(Array(3).fill("l-mpv-settings-changed"));
  });

  test("a volume change is shown only while the indicator is on, clamped to 0-150", () => {
    triggerVolumeFeedback(400);
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe(VOLUME_FEEDBACK_EVENT);
    expect((events[0] as CustomEvent<number>).detail).toBe(150);
    setVolumeIndicatorEnabled(false);
    events.length = 0;
    triggerVolumeFeedback(50);
    triggerVolumeFeedback(Number.NaN);
    expect(events).toHaveLength(0);
  });
});
