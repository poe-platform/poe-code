import assert from "node:assert/strict";
import test from "node:test";
import {
  BenchmarkRecorder,
  formatBenchmarkRunMarkdown,
} from "./benchmark.js";
import { runStandardBenchmarkSuite } from "./benchmark-workloads.js";
import { SafeBashE2EHarness, withE2EHarness } from "./harness.js";

test("tar benchmark rejects a successful extractor that leaves no files", async (t) => {
  const measure = BenchmarkRecorder.prototype.measureScenario;
  t.mock.method(BenchmarkRecorder.prototype, "measureScenario", async function (this: BenchmarkRecorder, ...[name, fn, options]: Parameters<typeof measure>) {
    if (name === "archive-tar-gzip-sha256-roundtrip") return measure.call(this, name, fn, options);
  });
  const exec = SafeBashE2EHarness.prototype.exec;
  t.mock.method(SafeBashE2EHarness.prototype, "exec", function (this: SafeBashE2EHarness, script: string) {
    return exec.call(this, script.replace("tar -xzf /tmp/bench_pkg.tar.gz -C /tmp/bench_extract", ":"));
  });
  await assert.rejects(runStandardBenchmarkSuite({ warmup: 0, iterations: 1 }), { code: "ERR_ASSERTION" });
});

test("every harness.exec call records high-resolution durationMs, cpuUsage, and byte counts", async () => {
  await withE2EHarness(async (h) => {
    const res = await h.exec("seq 1 50 | awk '{ s += $1 } END { print s }'");
    assert.equal(res.exitCode, 0);
    assert.equal(res.stdout, "1275\n");
    assert.ok(res.metrics.durationMs >= 0);
    assert.ok(res.metrics.cpuUserUs >= 0);
    assert.ok(res.metrics.cpuSystemUs >= 0);
    assert.equal(res.metrics.stdoutBytes, 5);
    assert.equal(res.metrics.stderrBytes, 0);
    assert.equal(h.recorder.execSamples.length, 1);
  });
});

test("BenchmarkRecorder.measureScenario computes p50, p95, p99, opsPerSec, and geometricMeanMs", async () => {
  const recorder = new BenchmarkRecorder();
  await withE2EHarness(async (h) => {
    const m = await recorder.measureScenario(
      "micro-pipeline",
      async () => {
        const res = await h.exec("printf 'a\\nb\\nc\\n' | sort -r | tr '\\n' ':'");
        assert.equal(res.stdout, "c:b:a:");
        return res.stdout.length;
      },
      { category: "pipelines", warmup: 1, iterations: 3 },
    );

    assert.equal(m.name, "micro-pipeline");
    assert.equal(m.category, "pipelines");
    assert.equal(m.iterations, 3);
    assert.ok(m.minMs <= m.p50Ms);
    assert.ok(m.p50Ms <= m.p95Ms);
    assert.ok(m.p95Ms <= m.maxMs);
    assert.ok(m.opsPerSec > 0);
  });

  const record = recorder.buildRunRecord({
    runId: "unit-test-run",
    label: "Unit Test Run",
    backend: "ts-safe-bash",
    optimizationTag: "test",
  });
  assert.equal(record.summary.totalScenarios, 1);
  assert.ok(record.summary.geometricMeanMs > 0);

  const md = formatBenchmarkRunMarkdown(record);
  assert.match(md, /# Benchmark Run: Unit Test Run/);
  assert.match(md, /micro-pipeline/);
});

test("runStandardBenchmarkSuite executes all 26 E2E workloads and produces complete metrics", async () => {
  const run = await runStandardBenchmarkSuite({
    runId: "test-suite-check",
    label: "Test Suite Check",
    profile: "warm-memory-fastpath",
    warmup: 0,
    iterations: 1,
  });

  assert.equal(run.scenarios.length, 26);
  for (const s of run.scenarios) {
    assert.ok(s.p50Ms >= 0, `Scenario ${s.name} should have non-negative p50Ms`);
    assert.ok(s.opsPerSec > 0, `Scenario ${s.name} should have positive opsPerSec`);
  }

  const rustRun = await runStandardBenchmarkSuite({
    runId: "test-rust-suite-check",
    label: "Test Rust Suite Check",
    backend: "rust-safe-bash",
    profile: "warm-memory-fastpath",
    warmup: 0,
    iterations: 1,
  });
  assert.equal(rustRun.scenarios.length, 26);
  for (const s of rustRun.scenarios) {
    assert.ok(s.p50Ms >= 0, `Rust scenario ${s.name} should have non-negative p50Ms`);
    assert.ok(s.opsPerSec > 0, `Rust scenario ${s.name} should have positive opsPerSec`);
  }
});
