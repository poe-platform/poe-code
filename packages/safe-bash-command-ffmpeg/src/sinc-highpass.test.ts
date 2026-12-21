import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { sincSourceSteps } from "./sinc-source.js";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./fixtures/sinc-highpass.json" with { type: "json" };

async function run(source: string, options: FfmpegCommandsOptions = {}, signal = new AbortController().signal, args: string[] = []) {
  const volume = Volume.fromJSON({});
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    args: ["-v", "error", "-f", "lavfi", "-i", source, ...args, "-f", "f32le", "/out"],
    cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { result, stderr, output: volume.existsSync("/out") ? volume.readFileSync("/out") as Buffer : undefined };
}

// Recorded FFmpeg 7.0.2 mono f32le output. Float transforms may differ by platform.
for (const { source, hex } of reference) {
  for (const round of [0, 1]) {
    it(`generates padded high-pass coefficients for ${source}, round=${round}`, async () => {
      const expected = Buffer.from(hex, "hex");
      const actual = await run(source.replace("round=0", `round=${round}`));
      assert.equal(actual.result.exitCode, 0, actual.stderr);
      assert.equal(actual.output!.length, expected.length);
      for (let i = 0; i < expected.length; i += 4) {
        assert.ok(Math.abs(actual.output!.readFloatLE(i) - expected.readFloatLE(i)) <= 1e-7, `sample ${i / 4}`);
      }
      const taps = Number(source.slice(source.lastIndexOf("=") + 1));
      assert.deepEqual(actual.output!.subarray(taps * 4), Buffer.alloc(expected.length - taps * 4));
    });
  }
}

it("preserves sample order across frame sizes, aliases and duration clipping", async () => {
  const source = reference[0]!.source;
  const whole = await run(source);
  for (const size of [1, 37, 2147483647]) {
    const actual = await run(source.replace("sample_rate=", "r=").replace("nb_samples=32", `n=${size}`));
    assert.equal(actual.result.exitCode, 0, actual.stderr);
    assert.deepEqual(actual.output, whole.output);
  }
  const clipped = await run(source, {}, undefined, ["-t", "0.002"]);
  assert.equal(clipped.result.exitCode, 0, clipped.stderr);
  assert.deepEqual(clipped.output, whole.output!.subarray(0, 16 * 4));
});

for (const limits of [{ maxMemoryBytes: 128 }, { maxSamplesPerTrack: 1 }, { maxDurationSeconds: 0.001 }]) {
  it(`checks sinc limits ${JSON.stringify(limits)}`, async () => {
    const actual = await run(reference[0]!.source, { limits });
    assert.notEqual(actual.result.exitCode, 0);
    assert.match(actual.stderr, /maxMemoryBytes|maxSamplesPerTrack|maxDurationSeconds/);
    assert.equal(actual.output, undefined);
  });
}

it("checks the CPU budget while generating coefficients", async () => {
  await assert.rejects(run(reference[0]!.source, { limits: { maxCpuMs: -1 } }), /maxCpuMs/);
});

it("cancels sinc generation between bounded sample batches", async () => {
  const controller = new AbortController();
  const pending = run("sinc=r=8000:hp=500:att=80:hptaps=32768:n=2147483647", {}, controller.signal);
  setImmediate(() => controller.abort(new Error("cancel sinc")));
  await assert.rejects(pending, /cancel sinc/);
});

for (const option of ["r=0", "n=0", "hp=4000", "hp=-1", "att=181", "hptaps=32769", "round=2", "missing=1", "phase=0"]) {
  it(`rejects invalid or unsupported sinc option ${option}`, async () => {
    const actual = await run(`sinc=r=8000:hp=500:hptaps=65:${option}`);
    assert.notEqual(actual.result.exitCode, 0);
    assert.match(actual.stderr, /sinc:/);
    assert.equal(actual.output, undefined);
  });
}

it("releases the reservation when sinc allocation is rejected", () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 128 });
  const steps = sincSourceSteps("r=8000:hp=500:att=80:hptaps=65", budget);
  assert.throws(() => { while (!steps.next().done) { /* consume bounded work */ } }, /maxMemoryBytes/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
