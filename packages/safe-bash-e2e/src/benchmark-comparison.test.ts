import assert from "node:assert/strict";
import { test } from "node:test";
import {
  compareBenchmarkRuns,
  formatComparisonMarkdown,
  type BenchmarkRunRecord,
} from "./benchmark.js";

function run(runId: string, timings: [string, number][]): BenchmarkRunRecord {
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
    scenarios: timings.map(([name, ms]) => ({
      name,
      category: "general",
      iterations: 1,
      warmupIterations: 0,
      minMs: ms,
      maxMs: ms,
      meanMs: ms,
      stddevMs: 0,
      p50Ms: ms,
      p95Ms: ms,
      p99Ms: ms,
      totalMs: ms,
      opsPerSec: 1000 / ms,
      meanCpuUserUs: 0,
      meanCpuSystemUs: 0,
      meanHeapDeltaBytes: 0,
      bytesProcessed: 0,
      throughputBytesPerSec: 0,
    })),
    summary: {
      totalScenarios: timings.length,
      totalDurationMs: timings.reduce((total, [, ms]) => total + ms, 0),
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
