// What one scenario run measures, and the results file both builds write.
import type { ProbeResult } from "./probe";
import { framePacing } from "./stats";

export type Metrics = {
  /** rAF frames that came more than 1.5 display intervals after the last. */
  lateFrames: number;
  /** Display frames missed inside those late gaps. */
  droppedFrames: number;
  /** 95th percentile rAF gap, ms. */
  p95GapMs: number;
  worstGapMs: number;
  /** Long animation frames (over 50 ms), their count and summed duration. */
  loafCount: number;
  loafMs: number;
  loafBlockingMs: number;
  /** configure_liquid_glass invokes: what reaches mpv's glass shader. */
  glassSends: number;
  glassBytes: number;
  /** Every IPC invoke the page made. */
  ipcSends: number;
  /** CPU seconds spent during the run, per process. */
  cpuRenderer: number;
  cpuGpu: number;
  cpuBrowser: number;
  /** Aura.exe itself, which hosts libmpv. */
  cpuHost: number;
};

export const METRIC_LABELS: Record<keyof Metrics, string> = {
  lateFrames: "late frames",
  droppedFrames: "dropped frames",
  p95GapMs: "p95 frame gap (ms)",
  worstGapMs: "worst frame gap (ms)",
  loafCount: "long animation frames",
  loafMs: "long-frame time (ms)",
  loafBlockingMs: "long-frame blocking (ms)",
  glassSends: "glass sends",
  glassBytes: "glass bytes",
  ipcSends: "IPC sends",
  cpuRenderer: "CPU renderer (s)",
  cpuGpu: "CPU GPU process (s)",
  cpuBrowser: "CPU WebView2 browser (s)",
  cpuHost: "CPU Aura.exe + mpv (s)",
};

export const GLASS_COMMAND = "configure_liquid_glass";

export function toMetrics(
  probe: ProbeResult,
  interval: number,
  cpu: { renderer: number; gpu: number; browser: number; host: number },
): Metrics {
  const pace = framePacing(probe.stamps, interval);
  const glass = probe.ipc[GLASS_COMMAND] ?? { count: 0, bytes: 0 };
  return {
    lateFrames: pace.late,
    droppedFrames: pace.dropped,
    p95GapMs: round(pace.p95, 1),
    worstGapMs: round(pace.worst, 1),
    loafCount: probe.loaf.count,
    loafMs: round(probe.loaf.total, 1),
    loafBlockingMs: round(probe.loaf.blocking, 1),
    glassSends: glass.count,
    glassBytes: glass.bytes,
    ipcSends: Object.values(probe.ipc).reduce((n, s) => n + s.count, 0),
    cpuRenderer: round(cpu.renderer, 3),
    cpuGpu: round(cpu.gpu, 3),
    cpuBrowser: round(cpu.browser, 3),
    cpuHost: round(cpu.host, 3),
  };
}

export type ScenarioRun = {
  metrics: Metrics;
  frames: number;
  ms: number;
  ipc: Record<string, { count: number; bytes: number }>;
};

export type Results = {
  version: 1;
  label: string;
  startedAt: string;
  /** Display frame interval, ms, measured while idle. */
  intervalMs: number;
  viewport: { w: number; h: number; dpr: number };
  runsPerScenario: number;
  durationMs: number;
  /** Calibration: ms of busy wait added to every frame (0 for real runs). */
  burnMs: number;
  scenarios: Record<string, ScenarioRun[]>;
  /** Scenarios that could not run, and why. */
  skipped: Record<string, string>;
};

function round(v: number, places: number): number {
  const f = 10 ** places;
  return Math.round(v * f) / f;
}
