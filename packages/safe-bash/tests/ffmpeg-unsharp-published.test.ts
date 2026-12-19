import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function run(input: Buffer, format: string, size: string, filter: string) {
  const fs = createMemoryFuseFileSystem();
  const errors: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
        "-video_size", size, "-framerate", "4", "-i", "/in", "-vf", filter,
        "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(bytes.slice()); } }
    });
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    return Buffer.from(await readFuseFile(fs, "/out"));
  } finally {
    await fs.destroy();
  }
}

test("bundled unsharp matches the recorded three-frame YUV420 luma reference", async () => {
  // Independent FFmpeg 5.1.4 WASM reference, including borders and clipping.
  const input = Buffer.from("003c86de44b83aca6814ce966c5042424783cd258eca146c1d59a3fb61d557e78531ebb3896d5f5f64a0ea42abe731893a76c0187ef27404a24e08d0a68a7c7c81bd075fc8044ea6", "hex");
  const expected = Buffer.from("002985fc3fff00e67500ffa0774b2b294783cd258eca146c0046a2ff5cff0bff9200ffbd9468484664a0ea42abe731891663ff0079ff7800af2200ffb195857381bd075fc8044ea6", "hex");
  assert.deepEqual(await run(input, "yuv420p", "4x4", "unsharp=3:3:1"), expected);
});

// A central 128 impulse has a 3x3 binomial blur peak of 32, hence sharpened 224.
// For 5x3 and amount -0.7, the exact softened samples (including fixed-point
// rounding) are below. Add a constant per frame to check ordering and clipping.
const sharpened = [
  0, 0, 0, 0, 0, 0, 0,
  0, 0, -8, -16, -8, 0, 0,
  0, 0, -16, 224, -16, 0, 0,
  0, 0, -8, -16, -8, 0, 0,
  0, 0, 0, 0, 0, 0, 0
];
const softened = [
  0, 0, 0, 0, 0, 0, 0,
  0, 1, 5, 8, 5, 1, 0,
  0, 2, 11, 55, 11, 2, 0,
  0, 1, 5, 8, 5, 1, 0,
  0, 0, 0, 0, 0, 0, 0
];
for (const [format, chromaSize, alphaSize] of [
  ["yuv420p", 12, 0], ["yuv422p", 20, 0], ["yuv444p", 35, 0], ["yuva420p", 12, 35]
] as const) {
  for (const [filter, luma] of [
    ["unsharp=3:3:1", sharpened], ["unsharp=5:3:-0.7", softened],
    ["unsharp=3:3:0", undefined]
  ] as const) {
    test(`bundled ${filter} preserves subsampled chroma and alpha in three odd-sized ${format} frames`, async () => {
      const frameSize = 35 + 2 * chromaSize + alphaSize;
      const input = Buffer.concat(Array.from({ length: 3 }, (_, frame) => {
        const bytes = Buffer.from(Array.from({ length: frameSize }, (_, i) =>
          i < 35 ? frame * 16 : (i * 37 + frame * 53) % 256));
        bytes[17] = 128 + frame * 16;
        return bytes;
      }));
      const expected = Buffer.from(input);
      if (luma) {
        for (let frame = 0; frame < 3; frame++) {
          expected.set(luma.map(value => Math.max(0, Math.min(255, value + frame * 16))), frame * frameSize);
        }
      }
      assert.deepEqual(await run(input, format, "7x5", filter), expected);
    });
  }
}

for (const filter of [
  "unsharp=lx=3:ly=3:la=1",
  "unsharp=luma_msize_x=3:luma_msize_y=3:luma_amount=1"
]) {
  test(`bundled unsharp accepts named luma options: ${filter}`, async () => {
    const input = Buffer.alloc(94, 64);
    input[17] = 192;
    const expected = Buffer.from(input);
    expected.set(sharpened.map(value => Math.max(0, Math.min(255, value + 64))));
    assert.deepEqual(await run(input, "yuva420p", "7x5", filter), expected);
  });
}

test("bundled unsharp sharpens chroma independently with zero luma amount", async () => {
  const input = Buffer.alloc(105, 64);
  input[17] = 200;
  input[35 + 17] = 192;
  input[70 + 17] = 192;
  const expected = Buffer.from(input);
  for (const offset of [35, 70]) {
    expected.set(sharpened.map(value => Math.max(0, Math.min(255, value + 64))), offset);
  }
  assert.deepEqual(await run(input, "yuv444p", "7x5", "unsharp=lx=3:ly=3:la=0:cx=3:cy=3:ca=1"), expected);
});
