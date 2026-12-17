import assert from "node:assert/strict";
import test from "node:test";
import { BenchmarkRecorder } from "./benchmark.js";

for (const option of ["iterations", "warmup"] as const) {
  for (const value of [NaN, Infinity, -Infinity, 1.5, -1, Number.MAX_SAFE_INTEGER + 1, ...(option === "iterations" ? [0] : [])]) {
    test(`rejects ${option}=${value} before callbacks or recording`, async () => {
      const recorder = new BenchmarkRecorder();
      let calls = 0;
      await assert.rejects(recorder.measureScenario("invalid", async () => {
        calls++;
        throw new Error("callback must not run");
      }, { [option]: value }), {
        message: option === "iterations"
          ? "iterations must be a positive integer"
          : "warmup must be a nonnegative integer",
      });
      assert.equal(calls, 0);
      assert.deepEqual(recorder.scenarios, []);
    });
  }
}

for (const options of [{ warmup: 0, iterations: 1 }, { warmup: 1, iterations: 2 }, {}]) {
  test(`valid counts preserve callback indices and measured bytes: ${JSON.stringify(options)}`, async () => {
    const recorder = new BenchmarkRecorder();
    const calls: number[] = [];
    const metrics = await recorder.measureScenario("valid", async (i) => {
      calls.push(i);
      return 10;
    }, options);
    const warmup = options.warmup ?? 2;
    const iterations = options.iterations ?? 5;
    assert.deepEqual(calls, [
      ...Array.from({ length: warmup }, (_, i) => -1 - i),
      ...Array.from({ length: iterations }, (_, i) => i),
    ]);
    assert.equal(metrics.iterations, iterations);
    assert.equal(metrics.warmupIterations, warmup);
    assert.equal(metrics.bytesProcessed, 10 * iterations);
    for (const value of Object.values(metrics)) {
      if (typeof value === "number") assert.ok(Number.isFinite(value));
    }
    assert.deepEqual(recorder.scenarios, [metrics]);
  });
}
