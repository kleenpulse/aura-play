// The harness's comparison report (scripts/perf/compare.ts).
import { describe, expect, test } from "bun:test";
import { compareResults } from "./compare";
import type { Metrics, Results, ScenarioRun } from "./metrics";

const zero: Metrics = {
  lateFrames: 0,
  droppedFrames: 0,
  p95GapMs: 16.7,
  worstGapMs: 17,
  loafCount: 0,
  loafMs: 0,
  loafBlockingMs: 0,
  glassSends: 0,
  glassBytes: 0,
  ipcSends: 40,
  cpuRenderer: 0.2,
  cpuGpu: 0.1,
  cpuBrowser: 0.05,
  cpuHost: 0.3,
};

const runs = (cpu: number[]): ScenarioRun[] =>
  cpu.map((c) => ({ metrics: { ...zero, cpuRenderer: c }, frames: 240, ms: 4000, ipc: {} }));

const results = (label: string, cpu: number[], extra: Partial<Results> = {}): Results => ({
  version: 1,
  label,
  startedAt: "2026-01-01T00:00:00Z",
  intervalMs: 16.7,
  viewport: { w: 1280, h: 720, dpr: 1 },
  runsPerScenario: cpu.length,
  durationMs: 4000,
  burnMs: 0,
  scenarios: { "video-idle": runs(cpu) },
  skipped: {},
  ...extra,
});

describe("compareResults", () => {
  test("a separated metric is named beyond the noise; overlapping ones are noise", () => {
    const report = compareResults(results("main", [0.2, 0.21, 0.19, 0.2, 0.22]), results("branch", [0.3, 0.31, 0.29, 0.33, 0.3]));
    expect(report).toContain("| CPU renderer (s) | 0.200 (0.190–0.220) | 0.300 (0.290–0.330) | +0.100 (+50%) | **worse** (p=0.008) |");
    expect(report).toContain("- video-idle: CPU renderer (s) worse");
    // Metrics equal in every run are listed as noise; metrics zero in both builds are left out.
    expect(report).toContain("| IPC sends | 40 (40–40) | 40 (40–40) | 0 (0%) | noise |");
    expect(report).not.toContain("late frames");
  });

  test("nothing separated says so", () => {
    const report = compareResults(results("a", [0.2, 0.3, 0.2, 0.3]), results("b", [0.25, 0.2, 0.3, 0.2]));
    expect(report).toContain("Nothing: every difference is inside the run-to-run noise.");
    expect(report).toMatch(/\d+ metrics compared at p ≤ 0\.029 each, so about [\d.]+ may be flagged by chance/);
  });

  test("different viewports and calibration runs are flagged", () => {
    const report = compareResults(
      results("a", [0.2, 0.2, 0.2, 0.2]),
      results("b", [0.2, 0.2, 0.2, 0.2], { viewport: { w: 800, h: 600, dpr: 1 }, burnMs: 6 }),
    );
    expect(report).toContain("**Warning:** the viewports differ");
    expect(report).toContain("Calibration run: frames burn 0 ms (base) and 6 ms (head)");
  });
});
