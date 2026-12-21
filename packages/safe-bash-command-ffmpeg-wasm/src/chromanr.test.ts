import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

for (const [width, height, frames] of [[8, 6, 4], [32, 24, 4], [32, 24, 12]] as const) {
  for (const filter of ["null", "chromanr=thres=30:sizew=2:sizeh=2"]) {
    test(`${filter} preserves constant chroma and patterned luma in ${frames} ${width}x${height} frames`, async t => {
      const pixels = width * height;
      const input = Buffer.alloc(pixels * 3 * frames);
      for (let frame = 0; frame < frames; frame++) {
        const offset = frame * pixels * 3;
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            input[offset + y * width + x] = (13 * x + 29 * y + 37 * frame) % 256;
          }
        }
        input.fill(96, offset + pixels, offset + 2 * pixels);
        input.fill(160, offset + 2 * pixels, offset + 3 * pixels);
      }
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "yuv444p",
          "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf", filter,
          "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      // Every selected neighborhood has the same U/V averages; luma is untouched.
      // This identity also matches the recorded FFmpeg 7.0.2 output byte for byte.
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    });
  }
}
