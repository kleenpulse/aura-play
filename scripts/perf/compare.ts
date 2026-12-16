// Compare two harness results files: a baseline build and a changed one.
//   bun scripts/perf/compare.ts <base.json> <head.json>
// Prints a Markdown table per scenario. A metric is called better or worse
// only when every run of one build beats every run of the other (see stats.ts).
import { METRIC_LABELS, type Metrics, type Results } from "./metrics";
import { bestP, compare, type Comparison } from "./stats";

export function compareResults(base: Results, head: Results): string {
  const lines: string[] = [];
  lines.push(`# ${base.label} → ${head.label}`);
  lines.push("");
  lines.push(
    `${base.runsPerScenario} vs ${head.runsPerScenario} runs per scenario, ${head.durationMs} ms each, ` +
      `display interval ${base.intervalMs.toFixed(1)} / ${head.intervalMs.toFixed(1)} ms.`,
  );
  if (base.burnMs || head.burnMs) {
    lines.push("");
    lines.push(`Calibration run: frames burn ${base.burnMs ?? 0} ms (base) and ${head.burnMs ?? 0} ms (head) on purpose.`);
  }
  if (base.viewport.w !== head.viewport.w || base.viewport.h !== head.viewport.h || base.viewport.dpr !== head.viewport.dpr) {
    lines.push("");
    lines.push(`**Warning:** the viewports differ (${fmtViewport(base)} vs ${fmtViewport(head)}); the runs are not comparable.`);
  }
  const changed: string[] = [];
  let compared = 0;
  for (const name of Object.keys(head.scenarios)) {
    const a = base.scenarios[name];
    const b = head.scenarios[name];
    lines.push("");
    lines.push(`## ${name}`);
    if (!a?.length) {
      lines.push("", "No baseline runs.");
      continue;
    }
    lines.push("");
    lines.push("| metric | base median (min–max) | head median (min–max) | change | verdict |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (const key of Object.keys(METRIC_LABELS) as Array<keyof Metrics>) {
      const c = compare(
        a.map((r) => r.metrics[key]),
        b.map((r) => r.metrics[key]),
      );
      if (c.base.max === 0 && c.head.max === 0) continue;
      compared++;
      lines.push(`| ${METRIC_LABELS[key]} | ${fmtSummary(c.base)} | ${fmtSummary(c.head)} | ${fmtDelta(c)} | ${fmtVerdict(c)} |`);
      if (c.verdict === "better" || c.verdict === "worse") changed.push(`${name}: ${METRIC_LABELS[key]} ${c.verdict} (${fmtDelta(c)})`);
    }
  }
  for (const [name, why] of Object.entries(head.skipped)) lines.push("", `Skipped in head: ${name} (${why})`);
  for (const [name, why] of Object.entries(base.skipped)) lines.push("", `Skipped in base: ${name} (${why})`);
  lines.push("", "## Beyond the noise", "");
  lines.push(changed.length ? changed.map((c) => `- ${c}`).join("\n") : "Nothing: every difference is inside the run-to-run noise.");
  // Many metrics are tested at once, so a few flags come by chance alone.
  const p = bestP(base.runsPerScenario, head.runsPerScenario);
  lines.push(
    "",
    `${compared} metrics compared at p ≤ ${p.toFixed(3)} each, so about ${(compared * p).toFixed(1)} may be flagged by chance even with no change. ` +
      "Trust a flag that repeats across related scenarios or survives a second run; use `--runs 7` (p ≤ 0.001) for a decision.",
  );
  return lines.join("\n");
}

function fmtViewport(r: Results) {
  return `${r.viewport.w}×${r.viewport.h} @${r.viewport.dpr}`;
}

function fmtNum(v: number) {
  return Number.isInteger(v) ? String(v) : Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(Math.abs(v) >= 10 ? 1 : 3);
}

function fmtSummary(s: Comparison["base"]) {
  return `${fmtNum(s.median)} (${fmtNum(s.min)}–${fmtNum(s.max)})`;
}

function fmtDelta(c: Comparison) {
  const sign = c.delta > 0 ? "+" : "";
  const pct = c.deltaPct === null ? "" : ` (${sign}${(c.deltaPct * 100).toFixed(0)}%)`;
  return `${sign}${fmtNum(c.delta)}${pct}`;
}

function fmtVerdict(c: Comparison) {
  if (c.verdict === "better" || c.verdict === "worse") return `**${c.verdict}** (p=${c.p!.toFixed(3)})`;
  if (c.verdict === "too-few-runs") return "too few runs";
  return "noise";
}

if (import.meta.main) {
  const [basePath, headPath] = process.argv.slice(2);
  if (!basePath || !headPath) {
    console.error("usage: bun scripts/perf/compare.ts <base.json> <head.json>");
    process.exit(2);
  }
  const base = (await Bun.file(basePath).json()) as Results;
  const head = (await Bun.file(headPath).json()) as Results;
  console.log(compareResults(base, head));
}
