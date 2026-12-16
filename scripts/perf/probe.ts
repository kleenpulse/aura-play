// The in-page probe. These functions are sent to the page as source text
// (Cdp.run), so each one must stand alone: no imports, no outer variables.

export type ProbeResult = {
  ms: number;
  visible: boolean;
  stamps: number[];
  loaf: { count: number; total: number; blocking: number; worst: number };
  ipc: Record<string, { count: number; bytes: number }>;
};

/**
 * Install window.__auraPerf once. It taps window.fetch, because Tauri's IPC
 * posts each invoke to ipc.localhost/<command> and __TAURI_INTERNALS__ is frozen.
 */
export function installProbe(): boolean {
  const w = window as any;
  if (w.__auraPerf) return false;
  const state = {
    running: false,
    t0: 0,
    stamps: [] as number[],
    loaf: { count: 0, total: 0, blocking: 0, worst: 0 },
    ipc: {} as Record<string, { count: number; bytes: number }>,
    observer: null as PerformanceObserver | null,
  };
  const realFetch = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    if (state.running) {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const m = /ipc\.localhost\/([^/?#]+)/.exec(url);
      if (m) {
        const cmd = decodeURIComponent(m[1]);
        const body = init?.body;
        const bytes = typeof body === "string" ? body.length : body instanceof ArrayBuffer ? body.byteLength : 0;
        const slot = (state.ipc[cmd] ??= { count: 0, bytes: 0 });
        slot.count++;
        slot.bytes += bytes;
      }
    }
    return realFetch(input, init);
  };
  let burnMs = 0;
  const tick = (t: number) => {
    if (!state.running) return;
    state.stamps.push(t);
    // Calibration only: a known cost per frame, to prove the harness sees one.
    if (burnMs > 0) {
      const until = performance.now() + burnMs;
      while (performance.now() < until) {
        // busy
      }
    }
    requestAnimationFrame(tick);
  };
  w.__auraPerf = {
    start(burn = 0) {
      burnMs = burn;
      state.stamps = [];
      state.loaf = { count: 0, total: 0, blocking: 0, worst: 0 };
      state.ipc = {};
      state.observer = new PerformanceObserver((list) => {
        for (const e of list.getEntries() as any[]) {
          state.loaf.count++;
          state.loaf.total += e.duration;
          state.loaf.blocking += e.blockingDuration ?? 0;
          state.loaf.worst = Math.max(state.loaf.worst, e.duration);
        }
      });
      state.observer.observe({ type: "long-animation-frame", buffered: false });
      state.running = true;
      state.t0 = performance.now();
      requestAnimationFrame(tick);
    },
    async stop() {
      // One more frame, so a long frame that ends the run is reported.
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
      state.running = false;
      const ms = performance.now() - state.t0;
      if (state.observer) {
        for (const e of state.observer.takeRecords() as any[]) {
          state.loaf.count++;
          state.loaf.total += e.duration;
          state.loaf.blocking += e.blockingDuration ?? 0;
          state.loaf.worst = Math.max(state.loaf.worst, e.duration);
        }
        state.observer.disconnect();
      }
      return { ms, visible: document.visibilityState === "visible", stamps: state.stamps, loaf: state.loaf, ipc: state.ipc };
    },
    /** rAF timestamps over `ms` of idle, to find the display's frame interval. */
    async idleStamps(ms: number) {
      const stamps: number[] = [];
      const end = performance.now() + ms;
      await new Promise<void>((done) => {
        const f = (t: number) => {
          stamps.push(t);
          if (t < end) requestAnimationFrame(f);
          else done();
        };
        requestAnimationFrame(f);
      });
      return stamps;
    },
  };
  return true;
}

/** `burnMs` adds a known busy wait to every frame: a calibration, never for real runs. */
export function startProbe(burnMs: number): void {
  (window as any).__auraPerf.start(burnMs);
}

export function stopProbe(): Promise<ProbeResult> {
  return (window as any).__auraPerf.stop();
}

export function idleStamps(ms: number): Promise<number[]> {
  return (window as any).__auraPerf.idleStamps(ms);
}
