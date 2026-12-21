import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 neutral HSL overlay: Y=109, U=V=127, original alpha.
for (const [width, height, frames] of [[8, 6, 4], [32, 24, 4], [32, 24, 12]] as const) {
  test(`bundled ffmpeg colorize preserves alpha across ${width}x${height}/${frames} frames`, async () => {
    const size = width * height;
    const input = Buffer.from(Array.from({ length: size * 4 * frames }, (_, i) =>
      (13 * (i % width) + 29 * Math.floor(i % size / width) +
        37 * Math.floor(i / (size * 4)) + 53 * (Math.floor(i / size) % 4)) % 256));
    const expected = Buffer.concat(Array.from({ length: frames }, (_, frame) => Buffer.concat([
      Buffer.alloc(size, 109), Buffer.alloc(size * 2, 127),
      input.subarray((frame * 4 + 3) * size, (frame * 4 + 4) * size)
    ])));
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      for (const filter of ["null", "colorize=hue=0:saturation=0:lightness=0.5:mix=0"]) {
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuva444p",
            "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf", filter,
            "-fps_mode", "passthrough", "-pix_fmt", "yuva444p", "-bitexact", "-f", "rawvideo", "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), filter === "null" ? input : expected);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
        assert.equal(reserved, 0);
      }
    } finally {
      await fs.destroy();
    }
  });
}
