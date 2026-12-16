// Aura play's performance harness: drive a debug build over CDP through a set
// of scenarios, several runs each, and write what each run cost.
//
//   bun scripts/perf/run.ts --exe <dir>/Aura.exe --video <file> --audio <file> --label main
//   bun scripts/perf/run.ts --port 9333 ...        (attach to an Aura already started with CDP)
//   bun scripts/perf/compare.ts perf-results/main.json perf-results/branch.json
//   bun scripts/perf/run.ts --base <main>/Aura.exe --exe <branch>/Aura.exe ... (interleaved: the fair way)
//
// See scripts/perf/README.md for the method.
import { spawn, type Subprocess } from "bun";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Cdp, waitForCdp } from "./cdp";
import { parentPid, processCpuSeconds } from "./host-cpu";
import { toMetrics, type Results, type ScenarioRun } from "./metrics";
import { idleStamps, installProbe, startProbe, stopProbe } from "./probe";
import { SCENARIOS, type Scenario } from "./scenarios";
import { restoreStorage, snapshotStorage } from "./page";
import { frameInterval, median } from "./stats";
import { compareResults } from "./compare";

const { values: args } = parseArgs({
  options: {
    port: { type: "string", default: "9333" },
    exe: { type: "string" },
    video: { type: "string" },
    audio: { type: "string" },
    runs: { type: "string", default: "5" },
    duration: { type: "string", default: "4000" },
    only: { type: "string" },
    label: { type: "string", default: "run" },
    out: { type: "string" },
    list: { type: "boolean", default: false },
    burn: { type: "string", default: "0" },
    warmup: { type: "string", default: "1" },
    base: { type: "string" },
    "base-label": { type: "string", default: "base" },
  },
});

if (args.list) {
  for (const s of SCENARIOS) console.log(`${s.name.padEnd(18)} ${s.about}`);
  process.exit(0);
}

const port = Number(args.port);
const runs = Number(args.runs);
const durationMs = Number(args.duration);
const burnMs = Number(args.burn);
const warmup = Number(args.warmup);
const wanted = args.only ? new Set(args.only.split(",")) : null;
const scenarios = SCENARIOS.filter((s) => !wanted || wanted.has(s.name));
if (wanted) for (const name of wanted) if (!SCENARIOS.some((s) => s.name === name)) throw new Error(`unknown scenario ${name}`);
const outPath = args.out ?? join("perf-results", `${args.label}.json`);

/**
 * One session: start Aura (or attach), run the warm-up and `rounds` measured
 * rounds of every scenario, put the settings back, close what it started.
 */
async function session(exe: string | undefined, label: string, rounds: number): Promise<Results> {
  let app: Subprocess | null = null;
  if (exe) {
    if (await fetch(`http://127.0.0.1:${port}/json/version`).then(() => true, () => false)) {
      throw new Error(`port ${port} is already in use: close that Aura first, or attach to it without --exe`);
    }
    // Absolute, because Aura starts in its own folder.
    const path = resolve(exe);
    app = spawn([path], {
      cwd: dirname(path),
      env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` },
      stdout: "ignore",
      stderr: "ignore",
    });
  }
  let cdp: Cdp | null = null;
  let storage: Record<string, string | null> | null = null;
  try {
    await waitForCdp(port);
    cdp = await Cdp.connect(port);
    await waitForSteadyPage(cdp);
    await cdp.run(installProbe);
    const browserPid = (await cdp.browser.call<{ processInfo: Array<{ type: string; id: number }> }>("SystemInfo.getProcessInfo")).processInfo.find(
      (p) => p.type === "browser",
    )!.id;
    const hostPid = await parentPid(browserPid);
    storage = await cdp.run(snapshotStorage);

    const viewport = await cdp.eval<{ w: number; h: number; dpr: number }>(`({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio })`);
    const intervalMs = frameInterval(await cdp.run(idleStamps, 2000));
    if (burnMs > 0) console.log(`calibration: every frame burns ${burnMs} ms on purpose`);
    console.log(`${label}: Aura pid ${hostPid}, viewport ${viewport.w}×${viewport.h} @${viewport.dpr}, frame interval ${intervalMs.toFixed(2)} ms`);

    const results: Results = {
      version: 1,
      label,
      startedAt: new Date().toISOString(),
      intervalMs,
      viewport,
      runsPerScenario: rounds,
      burnMs,
      durationMs,
      scenarios: {},
      skipped: {},
    };
    const ctx = { cdp, video: args.video, audio: args.audio, durationMs };
    const active: Scenario[] = [];
    for (const s of scenarios) {
      const why = s.unavailable?.(ctx);
      if (why) results.skipped[s.name] = why;
      else active.push(s);
    }
    for (const [name, why] of Object.entries(results.skipped)) console.log(`skip ${name}: ${why}`);

    // Round robin, so slow drift (thermals, background work) spreads over every scenario.
    // Warm-up rounds run first and are not kept: the first pass wakes caches,
    // shaders and mpv's glass, and would read as an outlier.
    for (let round = 1 - warmup; round <= rounds; round++) {
      for (const s of active) {
        await s.prepare(ctx);
        await Bun.sleep(600);
        const cpu0 = await cpuNow(cdp, hostPid);
        await cdp.run(startProbe, burnMs);
        await s.drive(ctx);
        const probe = await cdp.run(stopProbe);
        const cpu1 = await cpuNow(cdp, hostPid);
        await s.finish?.(ctx);
        if (!probe.visible) throw new Error(`${s.name}: the page was hidden during the run, so its frames are throttled`);
        const run: ScenarioRun = {
          metrics: toMetrics(probe, intervalMs, {
            renderer: cpu1.renderer - cpu0.renderer,
            gpu: cpu1.gpu - cpu0.gpu,
            browser: cpu1.browser - cpu0.browser,
            host: cpu1.host - cpu0.host,
          }),
          frames: probe.stamps.length,
          ms: Math.round(probe.ms),
          ipc: probe.ipc,
        };
        const m = run.metrics;
        if (round >= 1) (results.scenarios[s.name] ??= []).push(run);
        console.log(
          `[${label} ${round >= 1 ? `${round}/${rounds}` : "warm-up"}] ${s.name.padEnd(18)} late ${m.lateFrames}, long ${m.loafCount}, ` +
            `glass ${m.glassSends}, ipc ${m.ipcSends}, cpu r ${m.cpuRenderer.toFixed(2)} g ${m.cpuGpu.toFixed(2)} host ${m.cpuHost.toFixed(2)}`,
        );
      }
    }
    return results;
  } finally {
    if (cdp && storage) await cdp.run(restoreStorage, storage).catch((e) => console.error(`could not restore settings: ${e}`));
    cdp?.close();
    if (app) {
      app.kill();
      await app.exited;
    }
  }
}

/** Adds one session's runs to the running total for its build. */
function merge(total: Results | null, next: Results): Results {
  if (!total) return next;
  for (const [name, list] of Object.entries(next.scenarios)) (total.scenarios[name] ??= []).push(...list);
  total.runsPerScenario += next.runsPerScenario;
  return total;
}

async function save(results: Results, path: string) {
  mkdirSync(dirname(path), { recursive: true });
  await Bun.write(path, JSON.stringify(results, null, 1));
  console.log(`wrote ${path}`);
}

if (args.base) {
  // Two builds, one round at a time in ABBA order, so drift between sessions
  // (other programs, heat) falls on both builds alike instead of on one.
  if (!args.exe) throw new Error("--base needs --exe as well: the build to compare against it");
  let base: Results | null = null;
  let head: Results | null = null;
  for (let round = 1; round <= runs; round++) {
    const order = round % 2 === 1 ? ["base", "head"] : ["head", "base"];
    for (const which of order) {
      if (which === "base") base = merge(base, await session(args.base, args["base-label"]!, 1));
      else head = merge(head, await session(args.exe, args.label!, 1));
    }
  }
  const basePath = join(dirname(outPath), `${args["base-label"]}.json`);
  await save(base!, basePath);
  await save(head!, outPath);
  console.log(`\n${compareResults(base!, head!)}`);
} else {
  const results = await session(args.exe, args.label!, runs);
  await save(results, outPath);
  for (const [name, list] of Object.entries(results.scenarios)) {
    const med = (pick: (r: ScenarioRun) => number) => median(list.map(pick));
    console.log(
      `${name.padEnd(18)} median late ${med((r) => r.metrics.lateFrames)}, long ${med((r) => r.metrics.loafCount)}, ` +
        `glass ${med((r) => r.metrics.glassSends)}, cpu renderer ${med((r) => r.metrics.cpuRenderer).toFixed(3)} s`,
    );
  }
}

/**
 * The page loads, may reload once while starting, and does startup work for a
 * while: wait until it has been loaded and unchanged for two seconds.
 */
async function waitForSteadyPage(cdp: Cdp, timeoutMs = 30_000) {
  const until = Date.now() + timeoutMs;
  let origin: number | null = null;
  while (Date.now() < until) {
    try {
      const now = await cdp.eval<number | null>(
        `document.readyState === "complete" && window.__TAURI_INTERNALS__ ? performance.timeOrigin : null`,
      );
      if (now !== null && now === origin) return;
      origin = now;
    } catch {
      origin = null; // the page went away mid-call: it is reloading
    }
    await Bun.sleep(2000);
  }
  throw new Error("the page never settled");
}

async function cpuNow(cdp: Cdp, hostPid: number) {
  const web = await cdp.cpuByType();
  return { renderer: web.renderer ?? 0, gpu: web.GPU ?? 0, browser: web.browser ?? 0, host: processCpuSeconds(hostPid) };
}
