import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import cases from "./fixtures/ffmpeg-shear-gbrap.json" with { type: "json" };

// Complete FFmpeg 7.0.2 raw GBRAP outputs, zlib/base64 encoded. Three frames
// exercise independent G/B/R/A ramps, background alpha, and both samplers.
for (const { name, size: [width = 0, height = 0], filter, expected } of cases) {
  test(`bundled ffmpeg matches every recorded GBRAP byte for ${name}`, async () => {
    const area = width * height;
    const coefficients = [[13, 17, 37], [29, 7, 11], [5, 31, 23], [9, 3, 19]];
    const input = Buffer.from(Array.from({ length: area * 4 * 3 }, (_, i) => {
      const [a = 0, b = 0, c = 0] = coefficients[Math.floor(i / area) % 4]!;
      return (a * (i % width) + b * Math.floor(i % area / width) + c * Math.floor(i / (area * 4))) % 256;
    }));
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gbrap",
          "-video_size", `${width}x${height}`, "-framerate", "3", "-i", "/in", "-vf", filter,
          "-fps_mode", "passthrough", "-pix_fmt", "gbrap", "-bitexact", "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, area * 4 * 3);
      assert.deepEqual(output, inflateSync(Buffer.from(expected, "base64")));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}
