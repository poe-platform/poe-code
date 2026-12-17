import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { BenchmarkRecorder } from "./benchmark.js";

// Exercise the real scenario callbacks with a shell that can report success
// despite doing no work, without loading optional command engines.
const stub = `data:text/javascript,${encodeURIComponent(`
export const scripts = [];
export let result = { stdout: '', stderr: '', exitCode: 0 };
export function respond(value) { result = value; scripts.length = 0; }
export class SafeBashE2EHarness {
  static async create() { return new SafeBashE2EHarness(); }
  shell = { createSession: () => ({ state: {}, exec: script => this.exec(script) }) };
  async exec(script) { scripts.push(script); return result; }
  dispose() {}
}
export function seedFilesOnFs() {}
export function createRustWasmBash() { return new SafeBashE2EHarness(); }
`)}`;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith("/benchmark-workloads.ts") &&
        (specifier === "./harness.js" || specifier === "@poe-code/safe-bash-rust")) {
      return { url: stub, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const { runStandardBenchmarkSuite } = await import("./benchmark-workloads.js");
const { respond, scripts } = await import(stub);
hooks.deregister();

test("every standard scenario rejects successful empty work", async (t) => {
  const scenarios = new Map<string, (iteration: number) => Promise<number | void>>();
  t.mock.method(BenchmarkRecorder.prototype, "measureScenario", async (name: string, fn: (iteration: number) => Promise<number | void>) => {
    scenarios.set(name, fn);
  });
  await runStandardBenchmarkSuite({ warmup: 0, iterations: 1 });
  assert.equal(scenarios.size, 26);
  for (const [name, run] of scenarios) {
    await t.test(name, async () => {
      respond({ stdout: "", stderr: "", exitCode: 0 });
      await assert.rejects(run(0), (error: unknown) => error instanceof assert.AssertionError || error instanceof SyntaxError);
    });
  }
});

test("pipeline checks output, diagnostics and status on every iteration", async (t) => {
  const measure = BenchmarkRecorder.prototype.measureScenario;
  t.mock.method(BenchmarkRecorder.prototype, "measureScenario", async function (this: BenchmarkRecorder, ...[name, fn, options]: Parameters<typeof measure>) {
    if (name === "pipeline-6-stage-stream") return measure.call(this, name, fn, options);
  });
  for (const result of [
    { stdout: "499\n", stderr: "", exitCode: 0 },
    { stdout: "500\n", stderr: "tr: failed\n", exitCode: 0 },
    { stdout: "500\n", stderr: "", exitCode: 1 },
  ]) {
    respond(result);
    await assert.rejects(runStandardBenchmarkSuite({ warmup: 0, iterations: 1 }));
  }
  respond({ stdout: "500\n", stderr: "", exitCode: 0 });
  const record = await runStandardBenchmarkSuite({ warmup: 1, iterations: 2 });
  assert.equal(record.scenarios.length, 1);
  assert.equal(scripts.length, 3);
  assert.ok(scripts.every((script: string) => script.startsWith("set -euo pipefail\n")));
});
