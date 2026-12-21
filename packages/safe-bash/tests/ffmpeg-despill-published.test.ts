import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: pure green becomes black; the other endpoint colors stay unchanged.
const palette = [[0, 0, 0], [255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255]];
for (const [width, height, frames] of [[8, 6, 4], [32, 24, 4], [32, 24, 12]] as const) {
  for (const filter of ["null", "despill=type=green:mix=0.5:expand=0:red=0:green=-1:blue=0:brightness=0:alpha=0"]) {
    test(`bundled ${filter} preserves endpoint RGB frames at ${width}x${height}/${frames}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.alloc(width * height * frames * 3);
      const expected = Buffer.alloc(input.length);
      for (let frame = 0; frame < frames; frame++) {
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const color = (x + 2 * y + frame) % palette.length;
            const offset = ((frame * height + y) * width + x) * 3;
            input.set(palette[color]!, offset);
            expected.set(palette[filter !== "null" && color === 2 ? 0 : color]!, offset);
          }
        }
      }
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "rgb24",
          "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf", filter,
          "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-bitexact", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    });
  }
}
