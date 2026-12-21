import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { firSourceSteps } from "./afirsrc.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./fixtures/afirsrc.json" with { type: "json" };

async function run(source: string, extra: string[] = [], options: FfmpegCommandsOptions = {}, signal = new AbortController().signal) {
  const volume = Volume.fromJSON({});
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    args: ["-v", "error", "-f", "lavfi", "-i", source, ...extra, "-f", "f32le", "/out"],
    cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { result, stderr, output: volume.existsSync("/out") ? volume.readFileSync("/out") as Buffer : undefined };
}

// Recorded FFmpeg 7.0.2 mono float PCM. FFT implementations can differ by a few ulps.
for (const { args, hex } of reference) {
  it(`generates ${args[5]}`, async () => {
    const { result, stderr, output } = await run(args[5]!);
    assert.equal(result.exitCode, 0, stderr);
    const expected = Buffer.from(hex, "hex");
    assert.equal(output!.length, expected.length);
    for (let i = 0; i < expected.length; i += 4) {
      assert.ok(Math.abs(output!.readFloatLE(i) - expected.readFloatLE(i)) <= 1e-7, `sample ${i / 4}`);
    }
  });
}

it("accepts aliases and positional options, independent of packet size", async () => {
  const expected = await run(reference[0]!.args[5]!);
  assert.equal(expected.result.exitCode, 0, expected.stderr);
  for (const source of [
    "afirsrc=taps=65:f=0 0.25 0.5 1:m=1 1 0 0:p=0 0 0 0:r=8000:n=1:w=hann",
    "afirsrc=65:0 0.25 0.5 1:1 1 0 0:0 0 0 0:8000:2147483647:hann"
  ]) {
    const { result, stderr, output } = await run(source);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, expected.output);
  }
});

it("clips output duration without changing coefficients", async () => {
  const source = reference[0]!.args[5]!;
  const full = await run(source);
  assert.equal(full.result.exitCode, 0, full.stderr);
  const clipped = await run(source, ["-t", "0.002"]);
  assert.equal(clipped.result.exitCode, 0, clipped.stderr);
  assert.deepEqual(clipped.output, full.output!.subarray(0, 16 * 4));
});

it("keeps zero magnitude silent and rounds even tap counts up", async () => {
  const { result, stderr, output } = await run("afirsrc=t=64:m=0 0:r=8000:n=32");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, Buffer.alloc(65 * 4));
});

for (const limits of [{ maxMemoryBytes: 1024 }, { maxSamplesPerTrack: 1 }, { maxDurationSeconds: 0.001 }]) {
  it(`enforces source limits ${JSON.stringify(limits)}`, async () => {
    const { result, stderr, output } = await run(reference[0]!.args[5]!, [], { limits });
    assert.notEqual(result.exitCode, 0);
    assert.match(stderr, /maxMemoryBytes|maxSamplesPerTrack|maxDurationSeconds|maxCpuMs/);
    assert.equal(output, undefined);
  });
}

it("cancels generation with a large requested packet", async () => {
  const controller = new AbortController();
  const pending = run("afirsrc=t=65535:n=2147483647", [], {}, controller.signal);
  setImmediate(() => controller.abort(new Error("cancel afirsrc")));
  await assert.rejects(pending, /cancel afirsrc/);
});

for (const options of ["t=8", "t=65536", "r=0", "n=0", "f=0 0.5", "f=0 0.8 0.5 1:m=1 1 0 0:p=0 0 0 0", "m=1", "p=NaN 0", "w=missing", "missing=1"]) {
  it(`rejects invalid source options ${options}`, async () => {
    const { result, output } = await run(`afirsrc=${options}`);
    assert.notEqual(result.exitCode, 0);
    assert.equal(output, undefined);
  });
}

it("enforces CPU limits", async () => {
  await assert.rejects(run("afirsrc", [], { limits: { maxCpuMs: -1 } }), /maxCpuMs/);
});

for (const maxMemoryBytes of [256, 1000, 2000]) {
  it(`releases allocations after a ${maxMemoryBytes}-byte memory limit`, () => {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    budget.allocateMemory(128);
    assert.throws(() => { for (const ignoredStep of firSourceSteps("t=65:n=32", budget)) { /* consume */ } }, /maxMemoryBytes/);
    assert.equal(budget.getStats().currentMemoryBytes, 128);
  });
}

it("releases source buffers when cancelled during coefficient generation", () => {
  const budget = new MediaBudgetTracker();
  const steps = firSourceSteps("t=65535:n=2147483647", budget);
  while (budget.getStats().currentMemoryBytes < 500000) assert.equal(steps.next().done, false);
  assert.throws(() => steps.throw(new Error("cancel coefficients")), /cancel coefficients/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
