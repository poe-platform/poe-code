import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./fixtures/anoisesrc.json" with { type: "json" };

async function run(source: string, options: FfmpegCommandsOptions = {}, signal = new AbortController().signal) {
  const volume = Volume.fromJSON({});
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    args: ["-v", "error", "-f", "lavfi", "-i", source, "-f", "f32le", "/out"],
    cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { result, stderr, output: volume.existsSync("/out") ? volume.readFileSync("/out") as Buffer : undefined };
}

// Recorded FFmpeg 7.0.2 mono f32le output, seed 314, amplitude 0.25.
for (const [color, hex] of Object.entries(reference)) {
  it(`generates deterministic ${color} noise with matching aliases and packet boundaries`, async () => {
    const expected = Buffer.from(hex, "hex");
    const long = await run(`anoisesrc=r=8000:amplitude=0.25:duration=0.064:color=${color}:s=314:nb_samples=64:density=0.25`);
    assert.equal(long.result.exitCode, 0, long.stderr);
    assert.equal(long.output!.length, expected.length);
    for (let i = 0; i < expected.length; i += 4) {
      assert.ok(Math.abs(long.output!.readFloatLE(i) - expected.readFloatLE(i)) <= 1e-7, `sample ${i / 4}`);
    }
    for (const n of [64, 37, 1024]) {
      const alias = await run(`anoisesrc=sample_rate=8000:a=0.25:d=0.064:colour=${color}:seed=314:n=${n}:density=0.25`);
      assert.equal(alias.result.exitCode, 0, alias.stderr);
      assert.deepEqual(alias.output, long.output);
    }
  });
}

it("rejects noise buffers before exceeding the memory limit", async () => {
  const { result, stderr, output } = await run("anoisesrc=r=8000:d=1:s=314", { limits: { maxMemoryBytes: 1024 } });
  assert.notEqual(result.exitCode, 0);
  assert.match(stderr, /maxMemoryBytes/);
  assert.equal(output, undefined);
});

it("checks the CPU budget while generating noise", async () => {
  await assert.rejects(run("anoisesrc=r=8000:d=1:s=314", { limits: { maxCpuMs: -1 } }), /maxCpuMs/);
});

it("cancels noise generation between bounded sample batches", async () => {
  const controller = new AbortController();
  const pending = run("anoisesrc=r=48000:d=10:s=314:n=2147483647", {}, controller.signal);
  setImmediate(() => controller.abort(new Error("cancel noise")));
  await assert.rejects(pending, /cancel noise/);
});

for (const option of ["r=14", "a=1.1", "d=-1", "c=6", "s=4294967296", "n=0", "density=2", "missing=1"]) {
  it(`rejects invalid noise option ${option}`, async () => {
    const { result, stderr, output } = await run(`anoisesrc=${option}`);
    assert.notEqual(result.exitCode, 0);
    assert.match(stderr, /anoisesrc:/);
    assert.equal(output, undefined);
  });
}

it("generates exact silence at zero amplitude", async () => {
  const { result, stderr, output } = await run("anoisesrc=r=8000:a=0:d=0.016:c=pink:s=314");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, Buffer.alloc(512));
});

it("reproduces the 128-sample white-noise case exactly", async () => {
  const { result, stderr, output } = await run("anoisesrc=r=8000:amplitude=0.25:duration=0.016:color=white:s=314:nb_samples=64:density=0.25");
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(output!.length, 512);
  assert.deepEqual(output, Buffer.from(reference.white, "hex").subarray(0, 512));
});

for (const limits of [{ maxSamplesPerTrack: 1 }, { maxDurationSeconds: 0.001 }]) {
  it(`checks source limits ${JSON.stringify(limits)}`, async () => {
    const { result, stderr, output } = await run("anoisesrc=r=8000:d=0.016:s=314:n=64", { limits });
    assert.notEqual(result.exitCode, 0);
    assert.match(stderr, /maxSamplesPerTrack|maxDurationSeconds/);
    assert.equal(output, undefined);
  });
}
