// `npm run bench` ends here: combine the k6 repeats in data/bench/<run>/ into one report.
//
// For each rate it shows the three paths' time to first token (the median across repeats of
// each percentile, and the spread across repeats), what the proxy and Restate each add, and
// each process's average CPU while the step ran. Also written to report.json beside the inputs.

import fs from "node:fs";
import path from "node:path";

type Step = {
  path: "direct" | "proxy" | "restate";
  rate: number;
  name: string;
  count: number;
  p50: number;
  p90: number;
  p99: number;
  p999: number;
  max: number;
  failed: number;
  dropped: number;
  window: { startAt: number; endAt: number };
};
type CpuSample = { at: number; group: string; cpu: number };

const runDir = process.argv[2];
const repeats = readRepeats(runDir);
const cpu = readCpu(path.join(runDir, "cpu.csv"));
const rates = [...new Set(repeats[0].map((s) => s.rate))];
const percentiles = ["p50", "p90", "p99", "p999", "max"] as const;

const report = rates.map((rate) => ({ rate, paths: pathsAt(rate), cpu: cpuDuring(stepsNamed(`restate_${rate}`)) }));
printLatencies();
printAddedLatency();
printCpu();
fs.writeFileSync(path.join(runDir, "report.json"), JSON.stringify(report, null, 2));
console.log(`\nfull results: ${runDir}/`);

// ------------------------------------------------------------------ combining repeats

function readRepeats(dir: string): Step[][] {
  return fs
    .readdirSync(dir)
    .filter((f) => /^repeat-\d+\.json$/.test(f))
    .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")).steps);
}

function stepsNamed(name: string): Step[] {
  return repeats.map((steps) => steps.find((s) => s.name === name)!);
}

/** For each path: each percentile's median and range across repeats, plus totals. */
function pathsAt(rate: number) {
  return Object.fromEntries(
    (["direct", "proxy", "restate"] as const).map((p) => {
      const runs = stepsNamed(`${p}_${rate}`);
      const stats = Object.fromEntries(percentiles.map((q) => [q, spread(runs.map((r) => r[q]))]));
      return [p, { ...stats, count: sum(runs, "count"), failed: sum(runs, "failed"), dropped: sum(runs, "dropped") }];
    }),
  ) as Record<Step["path"], Record<(typeof percentiles)[number], Spread> & { count: number; failed: number; dropped: number }>;
}

type Spread = { median: number; min: number; max: number };

function spread(values: number[]): Spread {
  const sorted = values.filter((v) => v !== undefined).sort((a, b) => a - b);
  return { median: sorted[Math.floor((sorted.length - 1) / 2)], min: sorted[0], max: sorted.at(-1)! };
}

function sum(runs: Step[], field: "count" | "failed" | "dropped") {
  return runs.reduce((total, r) => total + (r[field] ?? 0), 0);
}

// ------------------------------------------------------------------ CPU

function readCpu(file: string): CpuSample[] {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [at, group, value] = line.split(",");
      return { at: Number(at), group, cpu: Number(value) };
    });
}

/** Each process group's average %CPU over the steps' windows (100 = one core). */
function cpuDuring(runs: Step[]): Record<string, number> {
  const inWindow = cpu.filter((s) => runs.some((r) => s.at >= r.window.startAt && s.at < r.window.endAt));
  const seconds = new Set(inWindow.map((s) => s.at)).size || 1;
  const totals: Record<string, number> = {};
  for (const s of inWindow) totals[s.group] = (totals[s.group] ?? 0) + s.cpu;
  return Object.fromEntries(Object.entries(totals).map(([g, total]) => [g, Math.round(total / seconds)]));
}

// ------------------------------------------------------------------ printing

function ms(v: number | undefined) {
  return (v === undefined || Number.isNaN(v) ? "-" : v.toFixed(0)).padStart(5);
}

function printLatencies() {
  console.log(`\nTime to first token, ms. Median of ${repeats.length} repeats; [min–max across repeats] for p50 and p99.\n`);
  console.log("  rate/s  path        n   p50 [range]       p90   p99 [range]     p99.9   max  failed dropped");
  for (const { rate, paths } of report)
    for (const [name, s] of Object.entries(paths))
      console.log(
        `  ${String(rate).padStart(6)}  ${name.padEnd(8)}${String(s.count).padStart(6)} ${ms(s.p50.median)} [${ms(s.p50.min)}–${ms(s.p50.max)}]` +
          ` ${ms(s.p90.median)} ${ms(s.p99.median)} [${ms(s.p99.min)}–${ms(s.p99.max)}] ${ms(s.p999.median)} ${ms(s.max.median)}` +
          `${String(s.failed).padStart(8)}${String(s.dropped).padStart(8)}`,
      );
}

/** Differences of percentiles (not percentiles of differences), from the medians across repeats. */
function printAddedLatency() {
  console.log("\nAdded latency, ms: proxy = proxy − direct; Restate = restate − proxy (same percentile).\n");
  console.log("  rate/s   proxy p50  p99   Restate p50   p99");
  for (const { rate, paths: p } of report) {
    const add = (a: Spread, b: Spread) => a.median - b.median;
    console.log(
      `  ${String(rate).padStart(6)}   ${ms(add(p.proxy.p50, p.direct.p50))}${ms(add(p.proxy.p99, p.direct.p99))}` +
        `      ${ms(add(p.restate.p50, p.proxy.p50))} ${ms(add(p.restate.p99, p.proxy.p99))}`,
    );
  }
}

function printCpu() {
  const groups = [...new Set(report.flatMap((r) => Object.keys(r.cpu)))].sort();
  if (!groups.length) return;
  console.log("\nAverage %CPU during the restate steps (100 = one core):\n");
  console.log("  rate/s " + groups.map((g) => g.padStart(17)).join(""));
  for (const { rate, cpu: c } of report) console.log(`  ${String(rate).padStart(6)} ` + groups.map((g) => String(c[g] ?? 0).padStart(17)).join(""));
}
