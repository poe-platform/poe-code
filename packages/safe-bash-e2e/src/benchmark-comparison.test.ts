import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  compareBenchmarkRuns,
  formatComparisonMarkdown,
  type BenchmarkRunRecord,
} from "./benchmark.js";

function run(runId: string, timings: readonly (readonly [string, number, number?])[]): BenchmarkRunRecord {
  return {
    runId,
    label: runId,
    backend: "recorded",
    optimizationTag: "baseline",
    timestamp: "2026-12-15T00:00:00Z",
    environment: {
      nodeVersion: "v24.0.0",
      platform: "linux",
      arch: "x64",
      cpuModel: "recorded",
      cpuCores: 1,
    },
    scenarios: timings.map(([name, ms, iterations = 1]) => ({
      name,
      category: "general",
      iterations,
      warmupIterations: 0,
      minMs: ms,
      maxMs: ms,
      meanMs: ms,
      stddevMs: 0,
      p50Ms: ms,
      p95Ms: ms,
      p99Ms: ms,
      totalMs: ms * iterations,
      opsPerSec: 1000 / ms,
      meanCpuUserUs: 0,
      meanCpuSystemUs: 0,
      meanHeapDeltaBytes: 0,
      bytesProcessed: 0,
      throughputBytesPerSec: 0,
    })),
    summary: {
      totalScenarios: timings.length,
      totalDurationMs: timings.reduce((total, [, ms, iterations = 1]) => total + ms * iterations, 0),
      geometricMeanMs: timings.length
        ? Math.exp(timings.reduce((total, [, ms]) => total + Math.log(ms), 0) / timings.length)
        : 0,
      meanOpsPerSec: timings.length
        ? timings.reduce((total, [, ms]) => total + 1000 / ms, 0) / timings.length
        : 0,
    },
  };
}

test("removing a 990 ms scenario cannot report a 100x speedup for unchanged work", () => {
  const baseline = run("baseline", [["shared", 10], ["removed", 990]]);
  const candidate = run("candidate", [["shared", 10]]);
  const before = structuredClone([baseline, candidate]);

  assert.throws(() => compareBenchmarkRuns(baseline, candidate), {
    message: 'Cannot compare benchmark runs with different scenarios: missing from baseline []; missing from candidate ["removed"].',
  });
  assert.deepEqual([baseline, candidate], before);
});

test("added and replaced scenarios are reported on both sides", () => {
  assert.throws(
    () => compareBenchmarkRuns(
      run("baseline", [["shared", 10], ["removed", 990]]),
      run("candidate", [["shared", 10], ["added", 990]]),
    ),
    { message: 'Cannot compare benchmark runs with different scenarios: missing from baseline ["added"]; missing from candidate ["removed"].' },
  );
  assert.throws(
    () => compareBenchmarkRuns(
      run("baseline", [["shared", 10]]),
      run("candidate", [["shared", 10], ["added", 990]]),
    ),
    { message: 'Cannot compare benchmark runs with different scenarios: missing from baseline ["added"]; missing from candidate [].' },
  );
});

test("disjoint and one-sided empty runs cannot produce a comparison", () => {
  for (const [baseline, candidate] of [
    [run("baseline", [["removed", 10]]), run("candidate", [["added", 10]])],
    [run("baseline", []), run("candidate", [["added", 10]])],
    [run("baseline", [["removed", 10]]), run("candidate", [])],
  ] as const) {
    assert.throws(() => compareBenchmarkRuns(baseline, candidate), /different scenarios/);
  }
});

test("matching scenarios compare by name regardless of order and format their speedup", () => {
  const baseline = run("baseline", [["first", 10], ["second", 30]]);
  const candidate = run("candidate", [["second", 15], ["first", 5]]);
  const before = structuredClone([baseline, candidate]);
  const report = compareBenchmarkRuns(baseline, candidate);

  assert.equal(report.overallGeometricMeanSpeedup, 2);
  assert.equal(report.overallTotalDurationSpeedup, 2);
  assert.deepEqual(report.scenarios.map(({ name, speedupP50, speedupMean }) => [name, speedupP50, speedupMean]), [
    ["second", 2, 2],
    ["first", 2, 2],
  ]);
  const markdown = formatComparisonMarkdown(report);
  assert.ok(markdown.includes("- **Geometric Mean Speedup (p50)**: **2.00x**"));
  assert.ok(markdown.includes("- **Total Duration Speedup**: **2.00x**"));
  assert.ok(markdown.includes("| general | first | 10.00 | 5.00 | **2.00x** | -50.0% |"));
  assert.deepEqual([baseline, candidate], before);
});

test("identical and empty scenario sets retain neutral speedups", () => {
  for (const baseline of [run("baseline", [["shared", 10]]), run("baseline", [])]) {
    const report = compareBenchmarkRuns(baseline, baseline);
    assert.equal(report.overallGeometricMeanSpeedup, 1);
    assert.equal(report.overallTotalDurationSpeedup, 1);
  }
});

const samplingCases = [
  { name: "fewer samples", baseline: [["copy", 10, 5]], candidate: [["copy", 10, 1]], speedup: 1 },
  { name: "more samples", baseline: [["copy", 10, 1]], candidate: [["copy", 10, 5]], speedup: 1 },
  { name: "different counts per scenario", baseline: [["copy", 10, 5], ["scan", 20, 3]], candidate: [["scan", 20, 7], ["copy", 10, 2]], speedup: 1 },
  { name: "faster work with fewer samples", baseline: [["copy", 10, 5]], candidate: [["copy", 5, 1]], speedup: 2 },
  { name: "faster work with different counts per scenario", baseline: [["copy", 10, 5], ["scan", 20, 3]], candidate: [["scan", 10, 7], ["copy", 5, 2]], speedup: 2 },
  { name: "matching counts", baseline: [["copy", 10, 5]], candidate: [["copy", 10, 5]], speedup: 1 },
  { name: "matching counts with faster work", baseline: [["copy", 10, 5]], candidate: [["copy", 5, 5]], speedup: 2 },
] as const;

for (const { name, baseline, candidate, speedup } of samplingCases) {
  test(`suite speedup measures one execution per scenario: ${name}`, () => {
    const baseRun = run("baseline", baseline);
    const candRun = run("candidate", candidate);
    const before = structuredClone([baseRun, candRun]);
    const report = compareBenchmarkRuns(baseRun, candRun);

    assert.equal(report.overallTotalDurationSpeedup, speedup);
    assert.equal(report.overallGeometricMeanSpeedup, speedup);
    assert.deepEqual(report.scenarios.map((s) => [s.name, s.speedupMean, s.speedupP50]),
      candidate.map(([name]) => [name, speedup, speedup]));
    assert.ok(formatComparisonMarkdown(report).includes(`- **Total Duration Speedup**: **${speedup.toFixed(2)}x**`));
    assert.deepEqual([baseRun, candRun], before);
  });
}

// Keep the real CLI comparison path; optional engines must never execute.
const compareScript = String.raw`
import { registerHooks } from 'node:module';
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/bench-cli.ts') &&
        !specifier.startsWith('node:') && specifier !== './benchmark.js') {
      const names = ['gitCommands', 'RustWasmBash', 'SafeBashE2EHarness',
        'gpgDistributionKey', 'codecInput', 'createLinuxCommandDirectory',
        'linuxCodecs', 'linuxCommands', 'nativePandoc', 'pandocWordSample',
        'linuxEnv', 'linuxMutations', 'observeMutation', 'readZipMembers',
        'resetEffects', 'runLinuxCommand', 'supportsHostPlugins',
        'runStandardBenchmarkSuite'];
      const source = names.map(name => 'export function ' + name +
        '() { throw new Error("unexpected benchmark workload"); }').join('\n');
      return { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true };
    }
    return next(specifier, context);
  }
});
process.argv.splice(1, 0, 'bench-cli.ts');
await import('./bench-cli.ts');
`;

test("CLI compares recorded runs independently of sampling counts", (t) => {
  const directory = fs.mkdtempSync(fileURLToPath(new URL(".comparison-test-", import.meta.url)));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const baselinePath = `${directory}/baseline.json`;
  const candidatePath = `${directory}/candidate.json`;

  for (const { name, baseline, candidate, speedup } of samplingCases) {
    const baselineJson = JSON.stringify(run("baseline", baseline));
    const candidateJson = JSON.stringify(run("candidate", candidate));
    fs.writeFileSync(baselinePath, baselineJson);
    fs.writeFileSync(candidatePath, candidateJson);
    const result = spawnSync(process.execPath, [
      "--import", "tsx", "--input-type=module", "-e", compareScript,
      "--", "--compare", baselinePath, candidatePath,
    ], {
      cwd: new URL(".", import.meta.url),
      env: { ...process.env, TSX_TSCONFIG_PATH: fileURLToPath(new URL("../tsconfig.json", import.meta.url)) },
      encoding: "utf8",
    });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.ok(result.stdout.includes(`- **Total Duration Speedup**: **${speedup.toFixed(2)}x**`), `${name}: ${result.stdout}`);
    assert.equal(fs.readFileSync(baselinePath, "utf8"), baselineJson);
    assert.equal(fs.readFileSync(candidatePath, "utf8"), candidateJson);
  }
});

for (const [description, baselineTimings, candidateTimings, input] of [
  ["identical duplicates", [["copy", 10], ["copy", 990]], [["copy", 10], ["copy", 990]], "baseline"],
  ["reordered duplicates", [["copy", 10], ["copy", 990]], [["copy", 990], ["copy", 10]], "baseline"],
  ["baseline-only duplicates", [["copy", 10], ["copy", 990]], [["copy", 10]], "baseline"],
  ["candidate-only duplicates", [["copy", 10]], [["copy", 10], ["copy", 990]], "candidate"],
  ["equal-valued duplicates", [["copy", 10]], [["copy", 10], ["copy", 10]], "candidate"],
] satisfies [string, [string, number][], [string, number][], string][]) {
  test(`rejects ${description} without changing either input`, () => {
    const baseline = run("before", baselineTimings);
    const candidate = run("after", candidateTimings);
    const before = structuredClone([baseline, candidate]);

    assert.throws(() => compareBenchmarkRuns(baseline, candidate), {
      message: `Cannot compare benchmark runs: duplicate scenario name "copy" in ${input}.`,
    });
    assert.deepEqual([baseline, candidate], before);
  });
}

test("unchanged unique scenarios retain neutral speedups in either order", () => {
  const baseline = run("baseline", [["copy-a", 10], ["copy-b", 990]]);
  for (const scenarios of [baseline.scenarios, [...baseline.scenarios].reverse()]) {
    const candidate = { ...baseline, runId: "candidate", scenarios };
    const before = structuredClone([baseline, candidate]);
    const report = compareBenchmarkRuns(baseline, candidate);

    assert.equal(report.overallGeometricMeanSpeedup, 1);
    assert.equal(report.overallTotalDurationSpeedup, 1);
    assert.ok(report.scenarios.every((scenario) => scenario.speedupP50 === 1 && scenario.speedupMean === 1));
    assert.deepEqual([baseline, candidate], before);
  }
});
