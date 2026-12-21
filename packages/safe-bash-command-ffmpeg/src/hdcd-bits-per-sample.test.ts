import assert from "node:assert/strict";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { hdcdAudio } from "./audio-hdcd.js";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 output for ordinary, unencoded 24-bit samples in signed 32-bit containers.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/hdcd-bits-per-sample.json.gz", import.meta.url))).toString()) as {
  frames: number; inputHex: string; expectedHex: string;
}[];

async function run(input: Buffer, filter = "hdcd=disable_autoconvert=1:bits_per_sample=24", options?: FfmpegCommandsOptions) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: ["-v", "error", "-y", "-f", "s32le", "-ar", "44100", "-ac", "2", "-i", "/in",
      "-af", filter, "-c:a", "pcm_s32le", "-f", "s32le", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, output: volume.readFileSync("/out") };
}

for (const fixture of cases) {
  it(`scales HDCD 24-bit input for all ${fixture.frames} stereo frames`, async () => {
    const actual = await run(Buffer.from(fixture.inputHex, "hex"));
    assert.equal(actual.result.exitCode, 0, actual.stderr);
    assert.deepEqual(actual.output, Buffer.from(fixture.expectedHex, "hex"));
  });
}

it("preserves signed 24-bit extrema and low bits in place without allocating audio buffers", async () => {
  const samples = [-8388608, -8388607, -1, 0, 1, 8388606, 8388607];
  const channel = Float32Array.from(samples, sample => sample / 8388608);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 0 });
  await hdcdAudio([channel, new Float32Array(0)], 44100, "bits_per_sample=24", "s32", budget);
  assert.deepEqual(Array.from(channel, sample => sample * 2147483648), samples.map(sample => sample * 128));
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

it("preserves aligned 24-bit extrema through PCM32 decoding and encoding", async () => {
  const samples = [-8388608, 8388607, -8388607, 8388606, -1, 1, 0, -2];
  const input = Buffer.alloc(samples.length * 4);
  const expected = Buffer.alloc(input.length);
  for (const [i, sample] of samples.entries()) {
    input.writeInt32LE(sample * 256, i * 4);
    expected.writeInt32LE(sample * 128, i * 4);
  }
  const actual = await run(input);
  assert.equal(actual.result.exitCode, 0, actual.stderr);
  assert.deepEqual(actual.output, expected);
});

it("handles short frames and a partial final sample block", async () => {
  const fixture = cases[0]!;
  const actual = await run(Buffer.from(fixture.inputHex, "hex").subarray(0, 1025 * 8),
    "asetnsamples=n=127:p=0,hdcd=disable_autoconvert=1:bits_per_sample=24");
  assert.equal(actual.result.exitCode, 0, actual.stderr);
  assert.deepEqual(actual.output, Buffer.from(fixture.expectedHex, "hex").subarray(0, 1025 * 8));
});

it("rejects unsupported bit depths and 24-bit analysis without replacing existing output", async () => {
  for (const filter of ["hdcd=bits_per_sample=23", "hdcd=bits_per_sample=25", "hdcd=bits_per_sample=NaN",
    "hdcd=bits_per_sample=", "hdcd=bits_per_sample=24:force_pe=1", "hdcd=bits_per_sample=24:analyze_mode=pe"]) {
    const actual = await run(Buffer.from(cases[0]!.inputHex, "hex"), filter);
    assert.notEqual(actual.result.exitCode, 0, filter);
    assert.ok(actual.stderr.includes("hdcd:"), actual.stderr);
    assert.equal(actual.output.toString(), "KEEP");
  }
});

it("enforces input, memory and output limits without replacing existing output", async () => {
  for (const limits of [{ maxInputBytes: 32 }, { maxMemoryBytes: 32 }, { maxOutputBytes: 32 }]) {
    const actual = await run(Buffer.from(cases[0]!.inputHex, "hex"), undefined, { limits });
    assert.notEqual(actual.result.exitCode, 0, actual.stderr);
    assert.equal(actual.output.toString(), "KEEP");
  }
});

it("checks CPU and cancellation within bounded 24-bit sample blocks", async t => {
  for (const failure of ["cpu", "cancel"] as const) {
    const channel = new Float32Array(8192).fill(0.25);
    const controller = new AbortController();
    const budget = new MediaBudgetTracker();
    const reason = new Error(`stop HDCD ${failure}`);
    let checks = 0;
    t.mock.method(budget, "checkCpu", () => {
      if (++checks === 2) {
        if (failure === "cpu") throw reason;
        controller.abort(reason);
      }
    });
    await assert.rejects(hdcdAudio([channel, new Float32Array(0)], 44100, "bits_per_sample=24", "s32", budget, controller.signal),
      error => error === reason);
    assert.equal(channel[0], 0.125);
    assert.equal(channel[2048], 0.25, "cancellation stops before the third block");
    assert.equal(checks, 2);
  }
});
