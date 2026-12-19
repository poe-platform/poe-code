import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg n7.0.2 vf_lut.c reference values for Y=negval, U=val/2,
// V=gammaval(2), A=negval. Include low bits and limited-range boundaries.
const samples = {
  8: {
    input: [0, 1, 15, 16, 17, 127, 235, 240, 255],
    output: [
      [235, 235, 235, 235, 234, 124, 16, 16, 16],
      [0, 0, 7, 8, 8, 63, 117, 120, 127],
      [16, 16, 16, 16, 16, 71, 230, 240, 240],
      [255, 254, 240, 239, 238, 128, 20, 15, 0]
    ]
  },
  10: {
    input: [0, 1, 60, 64, 68, 508, 940, 960, 1023],
    output: [
      [940, 940, 940, 940, 936, 496, 64, 64, 64],
      [0, 0, 30, 32, 34, 254, 470, 480, 511],
      [64, 64, 64, 64, 64, 284, 920, 960, 960]
    ]
  },
  16: {
    input: [0, 1, 3840, 4096, 4352, 32512, 60160, 61440, 65535],
    output: [
      [60160, 60160, 60160, 60160, 59904, 31744, 4096, 4096, 4096],
      [0, 0, 1920, 2048, 2176, 16256, 30080, 30720, 32767],
      [4096, 4096, 4096, 4096, 4097, 18177, 58908, 61440, 61440]
    ]
  }
};

for (const [format, sx, sy, depth, alpha] of [
  ["yuv420p", 2, 2, 8, false], ["yuv422p", 2, 1, 8, false],
  ["yuv444p", 1, 1, 8, false], ["yuva420p", 2, 2, 8, true],
  ["yuva444p", 1, 1, 8, true], ["yuv420p10le", 2, 2, 10, false],
  ["yuv420p16le", 2, 2, 16, false], ["yuv444p10le", 1, 1, 10, false],
  ["yuv444p16le", 1, 1, 16, false]
] as const) {
  test(`bundled lutyuv preserves sample depth and odd plane geometry (${format})`, async () => {
    const chroma = Math.ceil(5 / sx) * Math.ceil(3 / sy);
    const sizes = alpha ? [15, chroma, chroma, 15] : [15, chroma, chroma];
    const bytes = depth === 8 ? 1 : 2;
    const input = Buffer.alloc(3 * sizes.reduce((sum, size) => sum + size, 0) * bytes);
    const expected = Buffer.alloc(input.length);
    let offset = 0;
    for (let frame = 0; frame < 3; frame++) {
      for (const [plane, size] of sizes.entries()) {
        for (let i = 0; i < size; i++, offset += bytes) {
          const index = (i + plane + frame * 3) % samples[depth].input.length;
          input.writeUIntLE(samples[depth].input[index]!, offset, bytes);
          expected.writeUIntLE(samples[depth].output[plane]![index]!, offset, bytes);
        }
      }
    }
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.raw", input);
      const errors: Uint8Array[] = [];
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
          "-video_size", "5x3", "-framerate", "4", "-i", "/in.raw", "-vf",
          `lutyuv=y=negval:u=val/2:v=gammaval(2)${alpha ? ":a=negval" : ""}`,
          "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out.raw"],
        fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write() {} },
        stderr: { async write(data) { errors.push(data.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.raw")), input);
    } finally {
      await fs.destroy();
    }
  });
}
