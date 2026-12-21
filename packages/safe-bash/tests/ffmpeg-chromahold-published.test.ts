import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 agrees with this independent hard-selection model: constant
// matching chroma survives, distant chroma becomes 128, and Y/A stay exact.
for (const [width, height, frames, color, u, v] of [
  [8, 6, 4, "0x008080", 128, 128],
  [32, 24, 4, "0x008080", 128, 128],
  [32, 24, 12, "0x008080", 128, 128],
  // A non-neutral key distinguishes selection from unconditional desaturation.
  [8, 6, 4, "0x0060a0", 96, 160]
] as const) {
  test(`bundled chromahold preserves YUVA8 selection at ${width}x${height}/${frames} with ${color}`, async t => {
    const planeSize = width * height;
    const input = Buffer.alloc(planeSize * 4 * frames);
    const expected = Buffer.alloc(input.length);
    for (let frame = 0; frame < frames; frame++) {
      const offset = frame * planeSize * 4;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const index = y * width + x;
          input[offset + index] = expected[offset + index] = (13 * x + 29 * y + 37 * frame) % 256;
          input[offset + 3 * planeSize + index] = expected[offset + 3 * planeSize + index] =
            (31 * x + 11 * y + 47 * frame) % 256;
        }
      }
      for (const [plane, key] of [[1, u], [2, v]] as const) {
        const start = offset + plane * planeSize;
        input.fill([key, 0, 255, key][frame % 4]!, start, start + planeSize);
        expected.fill(frame % 4 === 0 || frame % 4 === 3 ? key : 128, start, start + planeSize);
      }
    }
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    for (const filter of ["null", `chromahold=color=${color}:yuv=1:similarity=0.125:blend=0`]) {
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuva444p",
          "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf", filter,
          "-fps_mode", "passthrough", "-pix_fmt", "yuva444p", "-bitexact", "-f", "rawvideo", "/out"],
        stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), filter === "null" ? input : expected, filter);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    }
  });
}
