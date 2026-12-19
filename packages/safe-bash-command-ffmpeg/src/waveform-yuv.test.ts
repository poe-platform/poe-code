import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import { visualizationOptions } from "./visualization-options.js";
import { createWaveform } from "./waveform.js";

// FFmpeg 5.1.4 WASM recordings, qualified against n7.0.2 vf_waveform.c.
// Four YUV444P frames: sample(x,y,plane,t) = (17*x + 33*y + 61*plane + 7*t) % 256.
for (const [width, height, hash] of [
  [16, 16, "569e8e791c4b3e1055b1ae0d69cc9449a0084ca656c17f5f2da15158a1f219bb"],
  [32, 24, "70b3f2fe16e8ad91f3c6e1be0b173025d1761ad986fdc4e728cbdb6669d7c2b2"]
] as const) it(`renders all four native YUV444P waveform frames at ${width}x${height}`, async () => {
  const input = Buffer.alloc(width * height * 3 * 4);
  for (let t = 0; t < 4; t++) for (let plane = 0; plane < 3; plane++) {
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      input[((t * 3 + plane) * height + y) * width + x] = (17 * x + 33 * y + 61 * plane + 7 * t) % 256;
    }
  }
  const volume = Volume.fromJSON({ "/in": input });
  const errors: Uint8Array[] = [];
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", `${width}x${height}`,
      "-framerate", "4", "-i", "/in", "-vf", "waveform", "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
  } as never, volume);
  assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
  const output = volume.readFileSync("/out") as Buffer;
  assert.equal(output.length, width * 256 * 3 * 4);
  assert.equal(createHash("sha256").update(output).digest("hex"), hash);
  for (let t = 0; t < 4; t++) {
    const frame = output.subarray(t * width * 256 * 3, (t + 1) * width * 256 * 3);
    assert.ok(frame.subarray(0, width * 256).every(value => value === 0 || value === 10));
    assert.ok(frame.subarray(width * 256).every(value => value === 127));
  }
  assert.deepEqual(volume.readFileSync("/in"), input);
});

function frame(height = 30): MediaVideoFrame {
  const data = new Uint8Array(2 * height * 4);
  const pixels = new Uint8Array(2 * height * 3);
  pixels.fill(80, 0, 2 * height);
  pixels.fill(128, 2 * height);
  return { width: 2, height, data, ptsSeconds: 0.25, durationSeconds: 0.25, keyframe: true,
    native: { format: 5, pixels, rgba: data, width: 2, height, colorspace: 2, fullRange: 0 } };
}

it("preserves timing and native planes while saturating repeated luma values", async () => {
  const input = frame();
  const before = structuredClone(input);
  const budget = new MediaBudgetTracker();
  const output = await createWaveform(visualizationOptions("waveform", ""), budget)(input);
  assert.deepEqual([output.width, output.height, output.ptsSeconds, output.durationSeconds], [2, 256, 0.25, 0.25]);
  const expected = new Uint8Array(2 * 256 * 3);
  expected.fill(127, 2 * 256);
  expected.fill(255, 175 * 2, 176 * 2);
  assert.deepEqual(output.native?.pixels, expected);
  assert.equal(output.native?.rgba, output.data);
  assert.equal(output.native?.width, output.width);
  assert.equal(output.native?.height, output.height);
  assert.deepEqual(input, before);
  assert.equal(budget.getStats().currentMemoryBytes, output.data.byteLength + expected.byteLength);
});

for (const limits of [{ maxMemoryBytes: 2 * 256 * 7 - 1 }, { maxPixelsPerFrame: 511 }, { maxFrames: 0 }]) {
  it(`bounds native waveform output: ${JSON.stringify(limits)}`, async () => {
    await assert.rejects(createWaveform(visualizationOptions("waveform", ""), new MediaBudgetTracker(limits))(frame()),
      error => error instanceof Error && error.message.includes(Object.keys(limits)[0]!));
  });
}

it("checks cancellation and CPU limits during native frame work", async t => {
  const input = frame(4096);
  const before = structuredClone(input);
  const budget = new MediaBudgetTracker();
  const controller = new AbortController();
  const stopped = new Error("stop native waveform");
  let checks = 0;
  t.mock.method(budget, "checkCpu", () => { if (++checks === 4) controller.abort(stopped); });
  await assert.rejects(createWaveform(visualizationOptions("waveform", ""), budget, controller.signal)(input), error => error === stopped);
  assert.equal(checks, 4);
  assert.deepEqual(input, before);
});

it("plots selected native chroma on luma for a row parade", async () => {
  const input = frame(2);
  const output = await createWaveform(visualizationOptions("waveform", "m=row:r=0:c=2:d=parade"), new MediaBudgetTracker())(input);
  assert.deepEqual([output.width, output.height], [256, 2]);
  const expected = new Uint8Array(256 * 2 * 3);
  expected.fill(127, 256 * 2);
  expected[128] = expected[256 + 128] = 20;
  assert.deepEqual(output.native?.pixels, expected);
});

it("ignores retained planes after RGB pixels change", async () => {
  const original = frame();
  const input = { ...original, data: original.data.slice() };
  const render = createWaveform(visualizationOptions("waveform", ""), new MediaBudgetTracker());
  const output = await render(input);
  const { native: ignoredNative, ...rgb } = input;
  const expected = await render(rgb);
  assert.deepEqual(output, expected);
});
