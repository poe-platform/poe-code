import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 preserves every RGB24 byte with zero-strength hue/saturation adjustment.
for (const [width, height, frames] of [[8, 6, 4], [32, 24, 4], [32, 24, 12]] as const) {
  test(`bundled huesaturation preserves RGB24 at ${width}x${height}/${frames}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.alloc(width * height * 3 * frames);
    for (let frame = 0; frame < frames; frame++) {
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          for (let component = 0; component < 3; component++) {
            input[((frame * height + y) * width + x) * 3 + component] =
              (13 * x + 29 * y + 37 * frame + 53 * component) % 256;
          }
        }
      }
    }
    await writeFuseFile(fs, "/in", input);
    for (const filter of ["null", "huesaturation=hue=0:saturation=0:intensity=0:strength=0"]) {
      const output = filter === "null" ? "/control" : "/out";
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", "rgb24",
          "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf", filter,
          "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-bitexact", "-f", "rawvideo", output],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, output)), input, filter);
    }
  });
}
