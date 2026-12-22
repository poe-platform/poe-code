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

// FFmpeg 7.0.2: two 32x8 YUV444P frames, 32x768 output per frame.
// Both option spellings produced these same bytes in two independent runs.
const expected = gunzipSync(readFileSync(new URL("./fixtures/waveform-chroma.yuv.gz", import.meta.url)));

for (const option of ["filter", "f"]) it(`renders native YUV444P waveform ${option}=chroma through EOF`, async () => {
  const input = Buffer.alloc(32 * 8 * 3 * 2);
  for (let t = 0; t < 2; t++) for (let c = 0; c < 3; c++) {
    for (let y = 0; y < 8; y++) for (let x = 0; x < 32; x++) {
      input[((t * 3 + c) * 8 + y) * 32 + x] = (19 + 71 * t + 67 * c + 31 * y + 13 * x) % 256;
    }
  }
  const volume = Volume.fromJSON({ "/in": input });
  const errors: Uint8Array[] = [];
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", "32x8",
      "-framerate", "2", "-i", "/in", "-vf", `waveform=components=7:${option}=chroma`,
      "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
  } as never, volume);
  assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
  const output = volume.readFileSync("/out") as Buffer;
  assert.equal(output.length, 32 * 768 * 3 * 2);
  assert.equal(output.findIndex((value, index) => value !== expected[index]), -1, "first differing native sample");
  assert.deepEqual(volume.readFileSync("/in"), input);
});

function frame(height = 30): MediaVideoFrame {
  const data = new Uint8Array(2 * height * 4);
  const pixels = new Uint8Array(2 * height * 3);
  pixels.fill(80, 0, 2 * height);
  pixels.fill(128, 2 * height);
  return { width: 2, height, data, ptsSeconds: 0.5, durationSeconds: 0.5, keyframe: true,
    native: { format: 5, pixels, rgba: data, width: 2, height, colorspace: 2, fullRange: 0 } };
}

it("saturates chroma traces on their own planes and preserves timing and memory accounting", async () => {
  const input = frame();
  const before = structuredClone(input);
  const budget = new MediaBudgetTracker();
  const output = await createWaveform(visualizationOptions("waveform", "f=chroma:c=7:d=parade"), budget)(input);
  assert.deepEqual([output.width, output.height, output.ptsSeconds, output.durationSeconds], [6, 256, 0.5, 0.5]);
  const expected = new Uint8Array(6 * 256 * 3);
  expected.fill(127, 6 * 256);
  // Constant Y/U/V = 80/128/128 gives trace bins 1/47/49 before mirroring.
  expected.fill(255, 254 * 6, 254 * 6 + 2);
  expected.fill(255, 6 * 256 + 208 * 6 + 2, 6 * 256 + 208 * 6 + 4);
  expected.fill(255, 12 * 256 + 206 * 6 + 4, 12 * 256 + 206 * 6 + 6);
  assert.deepEqual(output.native?.pixels, expected);
  assert.equal(output.native?.rgba, output.data);
  assert.deepEqual(input, before);
  assert.equal(budget.getStats().currentMemoryBytes, output.data.byteLength + expected.byteLength);
});

it("plots the minimum and maximum chroma bins in row mode without mirroring", async () => {
  const input = frame(1);
  input.native!.pixels.set([80, 80, 128, 0, 127, 254]);
  const output = await createWaveform(visualizationOptions("waveform", "f=chroma:m=row:r=0"), new MediaBudgetTracker())(input);
  assert.deepEqual([output.width, output.height], [256, 1]);
  const expected = new Uint8Array(256 * 3);
  expected.fill(127, 256);
  expected[0] = expected[255] = 10;
  assert.deepEqual(output.native?.pixels, expected);
});

for (const limits of [{ maxMemoryBytes: 2 * 256 * 7 - 1 }, { maxPixelsPerFrame: 511 }, { maxFrames: 0 }]) {
  it(`bounds chroma waveform output: ${JSON.stringify(limits)}`, async () => {
    await assert.rejects(createWaveform(visualizationOptions("waveform", "f=chroma"), new MediaBudgetTracker(limits))(frame()),
      error => error instanceof Error && error.message.includes(Object.keys(limits)[0]!));
  });
}

for (const stop of ["cancellation", "CPU budget"]) it(`checks ${stop} inside chroma frame processing`, async t => {
  const input = frame(4096);
  const before = structuredClone(input);
  const budget = new MediaBudgetTracker();
  const controller = new AbortController();
  const stopped = new Error(`stop chroma waveform: ${stop}`);
  let checks = 0;
  t.mock.method(budget, "checkCpu", () => {
    if (++checks !== 3) return;
    if (stop === "CPU budget") throw stopped;
    controller.abort(stopped);
  });
  await assert.rejects(createWaveform(visualizationOptions("waveform", "f=chroma"), budget, controller.signal)(input), error => error === stopped);
  assert.equal(checks, 3);
  assert.deepEqual(input, before);
});

it("rejects stale retained planes instead of treating RGB samples as YUV", async () => {
  const original = frame();
  const input = { ...original, data: original.data.slice() };
  await assert.rejects(createWaveform(visualizationOptions("waveform", "f=chroma"), new MediaBudgetTracker())(input),
    { message: "waveform: chroma requires retained YUV444P input without a graticule" });
});
