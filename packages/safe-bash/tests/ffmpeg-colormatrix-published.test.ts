import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 preserves limited-range YUV444P samples when U and V are neutral.
for (const [width, height, frames] of [[8, 6, 4], [32, 24, 4], [32, 24, 12]] as const) {
  test(`bundled colormatrix preserves neutral chroma at ${width}x${height}/${frames}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const planeSize = width * height;
    const input = Buffer.alloc(planeSize * 3 * frames, 128);
    for (let frame = 0; frame < frames; frame++) {
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          input[frame * planeSize * 3 + y * width + x] = 16 + (13 * x + 29 * y + 37 * frame) % 220;
        }
      }
    }
    await writeFuseFile(fs, "/in", input);
    for (const filter of ["null", "colormatrix=src=bt709:dst=bt601"]) {
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", "yuv444p",
          "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf", filter,
          "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input, filter);
    }
  });
}
