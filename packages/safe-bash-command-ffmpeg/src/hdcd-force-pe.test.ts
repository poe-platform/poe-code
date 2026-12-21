import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { hdcdAudio } from "./audio-hdcd.js";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 output for ordinary, unencoded stereo PCM16.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/hdcd-force-pe.json.gz", import.meta.url))).toString()) as {
  frames: number; inputHex: string; expectedHex: string;
}[];

async function run(input: Buffer, filter = "hdcd=disable_autoconvert=1:force_pe=1", options?: FfmpegCommandsOptions) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: ["-v", "error", "-y", "-f", "s16le", "-ar", "44100", "-ac", "2", "-i", "/in",
      "-af", filter, "-c:a", "pcm_s32le", "-f", "s32le", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, output: volume.readFileSync("/out") };
}

for (const fixture of cases) {
  it(`forces HDCD peak extension for all ${fixture.frames} stereo frames`, async () => {
    const actual = await run(Buffer.from(fixture.inputHex, "hex"));
    assert.equal(actual.result.exitCode, 0, actual.stderr);
    assert.deepEqual(actual.output, Buffer.from(fixture.expectedHex, "hex"));
  });
}

it("matches the reference transfer across every PCM16 value without allocating audio buffers", async () => {
  const channel = Float32Array.from({ length: 65536 }, (_, i) => (i - 32768) / 32768);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 0 });
  await hdcdAudio([channel, new Float32Array(0)], 44100, "force_pe=1", "s16", budget);
  const output = Buffer.alloc(channel.length * 4);
  for (let i = 0; i < channel.length; i++) output.writeInt32LE(channel[i]! * 2147483648, i * 4);
  // SHA-256 of the complete FFmpeg 7.0.2 peak table with signed PCM16 scaling.
  assert.equal(createHash("sha256").update(output).digest("hex"),
    "891688cd7ed4cbd6d33a1e3033203d3d51b291b4c44806c688a94b3773b8043d");
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

it("preserves baseline scaling when forced peak extension is disabled", async () => {
  const input = Buffer.from(cases[0]!.inputHex, "hex");
  const actual = await run(input, "hdcd=force_pe=0");
  assert.equal(actual.result.exitCode, 0, actual.stderr);
  const expected = Buffer.alloc(input.length * 2);
  for (let i = 0; i < input.length; i += 2) expected.writeInt32LE(input.readInt16LE(i) * 32768, i * 2);
  assert.deepEqual(actual.output, expected);
});

it("preserves exact peak extension across short audio frames and a partial final block", async () => {
  const fixture = cases[0]!;
  const actual = await run(Buffer.from(fixture.inputHex, "hex").subarray(0, 1025 * 4),
    "asetnsamples=n=127:p=0,hdcd=force_pe=true");
  assert.equal(actual.result.exitCode, 0, actual.stderr);
  assert.deepEqual(actual.output, Buffer.from(fixture.expectedHex, "hex").subarray(0, 1025 * 8));
});

it("rejects invalid and unsupported options without replacing existing output", async () => {
  for (const filter of ["hdcd=force_pe=2", "hdcd=disable_autoconvert=2", "hdcd=unknown=1",
    "hdcd=analyze_mode=lle", "hdcd=bits_per_sample=24", "hdcd=1:1", "aformat=sample_fmts=flt,hdcd=force_pe=1"]) {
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

it("checks CPU and cancellation within bounded sample blocks", async t => {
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
    await assert.rejects(hdcdAudio([channel, new Float32Array(0)], 44100, "force_pe=1", "s16", budget, controller.signal),
      error => error === reason);
    assert.equal(channel[0], 0.125);
    assert.equal(channel[2048], 0.25, "cancellation stops before the third block");
    assert.equal(checks, 2);
  }
});
