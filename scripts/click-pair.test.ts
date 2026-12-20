// A double-click on the film against two single clicks: which is which, and
// what happens to a pause the first click already made.
import { describe, expect, test } from "bun:test";
import { PAIR_MS, SINGLE_DELAY_MS, createClickPair, type ClickClock } from "../src/utils/clickPair";

/** A clock the test moves by hand; timers fire in order as it passes them. */
function fakeClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  const clock: ClickClock = {
    now: () => now,
    set: (run, ms) => {
      timers.set(nextId, { at: now + ms, run });
      return nextId++;
    },
    clear: (timer) => void timers.delete(timer),
  };
  const advance = (ms: number) => {
    const end = now + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].run();
    }
    now = end;
  };
  return { clock, advance, waiting: () => timers.size };
}

/** A film that is playing, with a click that pauses and a pair that goes fullscreen. */
function film(reversible = true) {
  const time = fakeClock();
  const clicks = createClickPair(time.clock);
  const state = { paused: false, fullscreen: false };
  const did: string[] = [];
  const pause = () => {
    state.paused = !state.paused;
    did.push(state.paused ? "pause" : "play");
  };
  const click = () =>
    clicks.click({
      single: pause,
      pair: () => {
        state.fullscreen = !state.fullscreen;
        did.push("fullscreen");
      },
      undoSingle: reversible ? pause : undefined,
    });
  return { ...time, clicks, state, did, click };
}

describe("a lone click", () => {
  test("acts after a short wait, so pausing feels instant", () => {
    const { click, advance, did, state } = film();
    click();
    advance(SINGLE_DELAY_MS - 1);
    expect(did).toEqual([]);
    advance(1);
    expect(did).toEqual(["pause"]);
    expect(state).toEqual({ paused: true, fullscreen: false });
  });

  test("two clicks far apart are two lone clicks", () => {
    const { click, advance, did } = film();
    click();
    advance(PAIR_MS + 1);
    click();
    advance(SINGLE_DELAY_MS);
    expect(did).toEqual(["pause", "play"]);
  });
});

describe("a pair of clicks", () => {
  test("a quick one goes fullscreen and never touches playback", () => {
    const { click, advance, did, state, waiting } = film();
    click();
    advance(120);
    click();
    advance(1000);
    expect(did).toEqual(["fullscreen"]);
    expect(state).toEqual({ paused: false, fullscreen: true });
    expect(waiting()).toBe(0);
  });

  test("a slow one, as from a touchpad, goes fullscreen too and playback ends as it was", () => {
    // The gaps that used to pause and resume instead: after the lone click's wait, inside Windows' double-click time.
    for (const gap of [SINGLE_DELAY_MS, 260, 340, 450, PAIR_MS]) {
      const { click, advance, did, state } = film();
      click();
      advance(gap);
      click();
      advance(1000);
      expect(did).toEqual(["pause", "play", "fullscreen"]);
      expect(state).toEqual({ paused: false, fullscreen: true });
    }
  });

  test("it leaves fullscreen the same way, with a paused film staying paused", () => {
    const { click, advance, state } = film();
    state.paused = true;
    state.fullscreen = true;
    click();
    advance(300);
    click();
    advance(1000);
    expect(state).toEqual({ paused: true, fullscreen: false });
  });

  test("a first click whose action cannot be put back still makes a pair", () => {
    const { click, advance, did } = film(false);
    click();
    advance(300);
    click();
    advance(1000);
    expect(did).toEqual(["pause", "fullscreen"]);
  });

  test("a third click starts over as a lone click", () => {
    const { click, advance, did } = film();
    click();
    advance(100);
    click();
    advance(100);
    click();
    advance(1000);
    expect(did).toEqual(["fullscreen", "pause"]);
  });

  test("four quick clicks are two pairs", () => {
    const { click, advance, did, state } = film();
    for (let n = 0; n < 4; n++) {
      click();
      advance(100);
    }
    advance(1000);
    expect(did).toEqual(["fullscreen", "fullscreen"]);
    expect(state).toEqual({ paused: false, fullscreen: false });
  });
});

describe("leaving", () => {
  test("a click that has not acted yet is forgotten", () => {
    const { click, clicks, advance, did, waiting } = film();
    click();
    clicks.cancel();
    expect(waiting()).toBe(0);
    advance(1000);
    expect(did).toEqual([]);
    // And the next click does not pair with the forgotten one.
    click();
    advance(SINGLE_DELAY_MS);
    expect(did).toEqual(["pause"]);
  });
});
