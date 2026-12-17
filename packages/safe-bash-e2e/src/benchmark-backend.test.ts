import assert from "node:assert/strict";
import test from "node:test";
import { BenchmarkRecorder } from "./benchmark.js";
import { runStandardBenchmarkSuite, type OptimizationProfile } from "./benchmark-workloads.js";
import { SafeBashE2EHarness, sb } from "./harness.js";

const profiles: OptimizationProfile[] = [
  "warm-memory-fastpath",
  "overlay-cow-fs",
  "strict-budgets-mount-dev",
];

for (const profile of profiles) {
  test(`TypeScript benchmark keeps cold starts on TypeScript under a Rust environment: ${profile}`, async (t) => {
    const previousBackend = process.env.SAFE_BASH_E2E_BACKEND;
    process.env.SAFE_BASH_E2E_BACKEND = "rust";
    t.after(() => {
      if (previousBackend === undefined) delete process.env.SAFE_BASH_E2E_BACKEND;
      else process.env.SAFE_BASH_E2E_BACKEND = previousBackend;
    });

    const create = t.mock.method(SafeBashE2EHarness, "create");
    const exec = t.mock.method(SafeBashE2EHarness.prototype, "exec");
    const dispose = t.mock.method(SafeBashE2EHarness.prototype, "dispose");
    const measureScenario = BenchmarkRecorder.prototype.measureScenario;
    // Exercise the real cold-start workload without running unrelated benchmarks.
    t.mock.method(BenchmarkRecorder.prototype, "measureScenario", async function (
      this: BenchmarkRecorder,
      ...[name, fn, options]: Parameters<BenchmarkRecorder["measureScenario"]>
    ) {
      if (name === "shell-cold-start-and-exec") {
        return measureScenario.call(this, name, fn, options);
      }
    });

    const run = await runStandardBenchmarkSuite({ profile, warmup: 0, iterations: 1 });
    assert.equal(run.backend, "ts-safe-bash");
    assert.equal(run.scenarios.length, 1);
    assert.equal(run.scenarios[0]!.bytesProcessed, 14);
    assert.equal(create.mock.callCount(), 2);
    const [warm, cold] = await Promise.all(create.mock.calls.map((call) => call.result));
    assert.ok(warm?.shell instanceof sb.Shell, "profile harness uses TypeScript");
    assert.ok(cold?.shell instanceof sb.Shell, "cold-start harness uses TypeScript");
    assert.equal(exec.mock.callCount(), 1);
    const result = await exec.mock.calls[0]!.result;
    assert.ok(result);
    assert.equal(result.stdout, "COLD_START_OK\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    assert.equal(dispose.mock.callCount(), 2);
    assert.deepEqual(dispose.mock.calls.map((call) => call.this), [cold, warm]);
  });
}
