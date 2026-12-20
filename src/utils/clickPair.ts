/**
 * Aura: telling a double-click on the film from two single clicks.
 *
 * A click on the film pauses and a double-click does something larger
 * (fullscreen, the full player, the normal window). A lone click cannot wait
 * long before it acts, or pausing feels slow, so it acts after
 * `SINGLE_DELAY_MS`. A second click used to count as the second of a pair
 * only inside that same short time. Windows gives a double-click half a
 * second, and a double tap on a touchpad is often slower than the short
 * wait, so such a pair paused and resumed and never did what was meant.
 *
 * Now a second click within `PAIR_MS` of the first is the second of a pair,
 * whether or not the first has already acted. If it has, and what it did can
 * be put back (a pause can: pause again), it is put back first, and then the
 * pair's action runs.
 */

/** How long a lone click waits before it acts. */
export const SINGLE_DELAY_MS = 220;
/** A second click this soon after the first makes a pair: Windows' own default double-click time. */
export const PAIR_MS = 500;

export interface ClickActions {
  /** What a lone click does. */
  single: () => void;
  /** What a pair of clicks does. */
  pair: () => void;
  /** Puts back what `single` did. Left out when that cannot be put back. */
  undoSingle?: () => void;
}

export interface ClickPair {
  /** A click that counts: the main button, on the film. */
  click: (actions: ClickActions) => void;
  /** Forgets a click that has not acted yet. */
  cancel: () => void;
}

/** The clock and timers the rule runs on; replaced in tests. */
export interface ClickClock {
  now: () => number;
  set: (run: () => void, ms: number) => number;
  clear: (timer: number) => void;
}

const BROWSER_CLOCK: ClickClock = {
  now: () => performance.now(),
  set: (run, ms) => window.setTimeout(run, ms),
  clear: (timer) => window.clearTimeout(timer),
};

interface First {
  at: number;
  /** Its lone-click action has run. */
  acted: boolean;
  undo?: () => void;
}

export function createClickPair(clock: ClickClock = BROWSER_CLOCK): ClickPair {
  /** The click a next one may pair with. */
  let first: First | null = null;
  let timer: number | null = null;

  const cancel = () => {
    if (timer !== null) clock.clear(timer);
    timer = null;
    first = null;
  };

  const click = (actions: ClickActions) => {
    const earlier = first;
    if (earlier && clock.now() - earlier.at <= PAIR_MS) {
      cancel();
      // The first click already acted as a lone one: that is taken back, when it can be.
      if (earlier.acted) earlier.undo?.();
      actions.pair();
      return;
    }
    cancel();
    const mine: First = { at: clock.now(), acted: false, undo: actions.undoSingle };
    first = mine;
    timer = clock.set(() => {
      timer = null;
      mine.acted = true;
      actions.single();
    }, SINGLE_DELAY_MS);
  };

  return { click, cancel };
}
