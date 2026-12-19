import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { oscilloscope } from "./oscilloscope.js";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 5.1.4 WASM recordings, qualified against n7.0.2 vf_datascope.c
// (SHA-256 05bd31d77be755b87ba3fd707a855d8557781adf0e4a2ea057cc82a4c0492089).
// The sampling, trace, scope, configuration and frame functions are byte-identical.
for (const [inputFormat, filter, outputFormat, hash] of [
  ["yuv444p", "oscilloscope", "yuv444p", "a0bd67eaf0d8086dc33fc31f8f473bc2d30344401c1b6999227dede5532afb01"],
  ["yuv444p", "oscilloscope=g=0:st=0:sc=0", "yuv444p", "8cbdeb315c5e9c1a93a16117fe9a585512ffc1c6b37a3b458fd85a5687913314"],
  ["yuv444p", "oscilloscope", "rgb24", "dd3db5520f5be447c5db1af58f30edfbf0edc6372c301427ff25f56af37d6405"],
  ["yuv444p", "oscilloscope=g=0:st=0:sc=0", "rgb24", "649ec160c2b417527b4c3c4e32a4d2c7729ea2062bda2ae3c5f4fc72249e19fc"],
  ["rgb24", "oscilloscope", "rgb24", "174049c5992c38c57b00a1e6ae44395f2f4f11c6667a4ecd2d1048275c89399e"],
  ["rgb24", "oscilloscope=g=0:st=0:sc=0", "rgb24", "26b1db0993778dfee3f193d90a05d85f4b426856a8c1916d4d664a6d9a08ef52"],
  ["yuv444p", "null", "yuv444p", "ef042228811993399709334cb554a4bc239d4638031550133057434195490d10"]
] as const) it(`renders ${inputFormat} ${filter} to ${outputFormat} without changing component semantics`, async () => {
  const width = 128, height = 96;
  const input = Buffer.alloc(width * height * 3);
  for (let c = 0; c < 3; c++) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const offset = inputFormat === "yuv444p" ? (c * height + y) * width + x : (y * width + x) * 3 + c;
    input[offset] = (x * 7 + y * 11 + c * 71) % 256;
  }
  const volume = Volume.fromJSON({ "/in": input });
  const errors: Uint8Array[] = [];
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", inputFormat, "-video_size", `${width}x${height}`,
      "-framerate", "4", "-i", "/in", "-vf", filter, "-frames:v", "1", "-fps_mode", "passthrough",
      "-pix_fmt", outputFormat, "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
  } as never, volume);
  assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
  const output = volume.readFileSync("/out") as Buffer;
  assert.equal(output.length, input.length);
  if (outputFormat === "yuv444p") assert.deepEqual(output.subarray(0, width), input.subarray(0, width));
  assert.equal(createHash("sha256").update(output).digest("hex"), hash);
  assert.deepEqual(volume.readFileSync("/in"), input);
});

function nativeFrame(width = 32, height = 24): MediaVideoFrame {
  const data = new Uint8Array(width * height * 4);
  const pixels = new Uint8Array(width * height * 3);
  for (let c = 0; c < 3; c++) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    pixels[(c * height + y) * width + x] = (x * 7 + y * 11 + c * 71) % 256;
  }
  return { width, height, data, ptsSeconds: 0.25, durationSeconds: 0.25, keyframe: true,
    native: { format: 5, pixels, rgba: data, width, height, colorspace: 2, fullRange: 0 } };
}

it("renders YUV statistics with CGA component labels", async () => {
  const frame = nativeFrame(1200, 100);
  const output = await oscilloscope(frame, 0, new MediaBudgetTracker(), undefined, "tx=0:ty=0");
  // First glyph in each statistics column, from FFmpeg's CGA ROM font.
  for (const [column, glyph] of [
    [0, [204, 204, 204, 120, 48, 48, 120, 0]],
    [1, [204, 204, 204, 204, 204, 204, 252, 0]],
    [2, [204, 204, 204, 204, 204, 120, 48, 0]]
  ] as const) {
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      if (glyph[y]! & (128 >> x)) {
        assert.equal(output.native!.pixels[(34 + y) * 1200 + 2 + column * 280 + x], 235);
      }
    }
  }
});

it("retains native ownership and timing without mutating input", async () => {
  const frame = nativeFrame();
  const before = structuredClone(frame);
  const output = await oscilloscope(frame, 1, new MediaBudgetTracker());
  assert.equal(output.native?.rgba, output.data);
  assert.equal(output.native?.format, 5);
  assert.equal(output.ptsSeconds, frame.ptsSeconds);
  assert.equal(output.durationSeconds, frame.durationSeconds);
  assert.deepEqual(frame, before);
  await assert.rejects(oscilloscope(frame, 0, new MediaBudgetTracker({ maxMemoryBytes: 32 * 24 * 7 - 1 })),
    error => error instanceof Error && error.message.includes("maxMemoryBytes"));
});

it("ignores stale native planes after RGB data changes", async () => {
  const frame = nativeFrame();
  const changed = { ...frame, data: frame.data.slice() };
  const { native: ignoredNative, ...rgb } = changed;
  assert.deepEqual(await oscilloscope(changed, 0, new MediaBudgetTracker()),
    await oscilloscope(rgb, 0, new MediaBudgetTracker()));
});

it("checks cancellation while drawing native planes", async t => {
  const frame = nativeFrame();
  const before = structuredClone(frame);
  const controller = new AbortController();
  const budget = new MediaBudgetTracker();
  let checks = 0;
  t.mock.method(budget, "checkCpu", () => { if (++checks === 4) controller.abort(); });
  await assert.rejects(oscilloscope(frame, 0, budget, controller.signal), { name: "AbortError" });
  assert.deepEqual(frame, before);
});

it("matches all six recorded native frames including the alternating sample marker", async () => {
  const hash = createHash("sha256");
  for (let t = 0; t < 6; t++) {
    const frame = nativeFrame();
    for (let c = 0; c < 3; c++) for (let y = 0; y < 24; y++) for (let x = 0; x < 32; x++) {
      frame.native!.pixels[(c * 24 + y) * 32 + x] = (13 * x + 169 * y + 71 * c + 67 * t) % 256;
    }
    const output = await oscilloscope(frame, t, new MediaBudgetTracker());
    hash.update(output.native!.pixels);
  }
  assert.equal(hash.digest("hex"), "ec5599f0b8e1afe6cdad0d66b6ac68f112908109dac289daa91f25169cbbdf2a");
});
