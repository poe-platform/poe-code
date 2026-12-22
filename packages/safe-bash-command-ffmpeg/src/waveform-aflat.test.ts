import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import { visualizationOptions } from "./visualization-options.js";
import { createWaveform } from "./waveform.js";

// Complete two-frame planar output recorded with FFmpeg 7.0.2.
const reference = gunzipSync(readFileSync(new URL("./fixtures/waveform-aflat.yuv.gz", import.meta.url)));

for (const option of ["filter", "f"]) it(`renders native YUV444P ${option}=aflat bytes for both frames`, async () => {
  const input = Buffer.alloc(32 * 8 * 3 * 2);
  for (let t = 0; t < 2; t++) for (let c = 0; c < 3; c++) {
    for (let y = 0; y < 8; y++) for (let x = 0; x < 32; x++) {
      input[((t * 3 + c) * 8 + y) * 32 + x] = (19 + 71 * t + 67 * c + 31 * y + 13 * x) % 256;
    }
  }
  const volume = Volume.fromJSON({ "/in": input });
  const errors: Uint8Array[] = [];
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", "32x8", "-framerate", "2",
      "-i", "/in", "-vf", `waveform=components=7:${option}=aflat:fm=size,showinfo`, "-fps_mode", "passthrough",
      "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
  } as never, volume);
  const stderr = Buffer.concat(errors).toString();
  assert.equal(result.exitCode, 0, stderr);
  assert.ok(stderr.includes("s:32x1536"), stderr);
  assert.ok(stderr.includes("sar:192/1"), stderr);
  assert.deepEqual(volume.readFileSync("/out"), reference);
  assert.deepEqual(volume.readFileSync("/in"), input);
});

function frame(height = 2): MediaVideoFrame {
  const data = new Uint8Array(2 * height * 4);
  const pixels = new Uint8Array(2 * height * 3);
  pixels.fill(80, 0, 2 * height);
  pixels.fill(128, 2 * height);
  return { width: 2, height, data, ptsSeconds: 0.5, durationSeconds: 0.5, keyframe: true,
    native: { format: 5, pixels, rgba: data, width: 2, height, colorspace: 2, fullRange: 0 } };
}

for (const mode of ["row", "column"]) it(`retains aflat planes, timing and allocation accounting in ${mode} mode`, async () => {
  const input = frame();
  const before = structuredClone(input);
  const budget = new MediaBudgetTracker();
  const output = await createWaveform(visualizationOptions("waveform", `f=aflat:m=${mode}:r=0`), budget)(input);
  assert.deepEqual([output.width, output.height], mode === "row" ? [512, 2] : [2, 512]);
  const expected = new Uint8Array(512 * 2 * 3);
  expected.fill(127, 512 * 2);
  for (let plane = 0; plane < 3; plane++) for (let pos = 0; pos < 2; pos++) {
    expected[plane * 1024 + (mode === "row" ? pos * 512 + 208 : 208 * 2 + pos)] = plane ? 147 : 20;
  }
  assert.deepEqual(output.native?.pixels, expected);
  assert.equal(output.native?.rgba, output.data);
  assert.equal(output.ptsSeconds, 0.5);
  assert.equal(output.durationSeconds, 0.5);
  assert.equal(budget.getStats().currentMemoryBytes, output.data.byteLength + expected.byteLength);
  assert.deepEqual(input, before);
});

for (const limits of [{ maxMemoryBytes: 2 * 512 * 7 - 1 }, { maxPixelsPerFrame: 1023 }, { maxFrames: 0 }]) {
  it(`bounds aflat output: ${JSON.stringify(limits)}`, async () => {
    await assert.rejects(createWaveform(visualizationOptions("waveform", "f=aflat"), new MediaBudgetTracker(limits))(frame()),
      error => error instanceof Error && error.message.includes(Object.keys(limits)[0]!));
  });
}

it("checks CPU and cancellation inside aflat input processing", async t => {
  const input = frame(4096);
  const before = structuredClone(input);
  const budget = new MediaBudgetTracker();
  const controller = new AbortController();
  const reason = new Error("stop aflat");
  let checks = 0;
  t.mock.method(budget, "checkCpu", () => { if (++checks === 3) controller.abort(reason); });
  await assert.rejects(createWaveform(visualizationOptions("waveform", "f=aflat"), budget, controller.signal)(input),
    error => error === reason);
  assert.equal(checks, 3);
  assert.deepEqual(input, before);
});

it("retains aflat peak envelopes on all three planes across frames", async () => {
  const budget = new MediaBudgetTracker();
  const render = createWaveform(visualizationOptions("waveform", "f=aflat:e=peak"), budget);
  await render(frame());
  const input = frame();
  input.native!.pixels.fill(100, 0, 4);
  const output = await render(input);
  const expected = new Uint8Array(1024 * 3);
  expected.fill(127, 1024);
  for (let plane = 0; plane < 3; plane++) for (const bin of [283, 303]) {
    expected.fill(255, plane * 1024 + bin * 2, plane * 1024 + bin * 2 + 2);
  }
  assert.deepEqual(output.native?.pixels, expected);
  assert.equal(budget.getStats().currentMemoryBytes, 2 * 1024 * 7 + 2 * 3 * 4);
});

it("rejects stale retained planes and unsupported aflat graticules", async () => {
  const input = frame();
  await assert.rejects(createWaveform(visualizationOptions("waveform", "f=aflat"), new MediaBudgetTracker())(
    { ...input, data: input.data.slice() }), /requires retained YUV444P/);
  await assert.rejects(createWaveform(visualizationOptions("waveform", "f=aflat:g=green"), new MediaBudgetTracker())(input),
    /without a graticule/);
});
