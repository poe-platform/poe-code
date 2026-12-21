import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 preserves these constant fields and bypasses patterned planes.
for (const [width, height, count] of [[8, 6, 4], [32, 24, 4], [32, 24, 12]] as const) {
  for (const planes of [1, 0]) {
    test(`bundled dblur preserves ${width}x${height}/${count} frames with planes=${planes}`, async () => {
      const size = width * height;
      const input = Buffer.from(Array.from({ length: size * count }, (_, i) => planes
        ? [64, 96, 160, 192][Math.floor(i / size) % 4]!
        : (13 * (i % width) + 29 * (Math.floor(i / width) % height) + 37 * Math.floor(i / size)) % 256));
      const fs = createMemoryFuseFileSystem();
      let reserved = 0;
      try {
        await writeFuseFile(fs, "/in", input);
        for (const filter of ["null", `dblur=angle=30:radius=2:planes=${planes}`]) {
          let stderr = "";
          const result = await createFfmpegCommand().execute({
            command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gray",
              "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf", filter,
              "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
            fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
            stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
            memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
          assert.equal(reserved, 0);
        }
      } finally {
        await fs.destroy();
      }
    });
  }
}
