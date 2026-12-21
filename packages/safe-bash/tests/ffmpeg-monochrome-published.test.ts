import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 results, also checked against the matched-chroma identity.
for (const [width, height, count, hash] of [
  [8, 6, 4, "05d9bb5ef493706000698c68f2e8a70f3d9a40c47f0011b02d828b4d8f5c4634"],
  [32, 24, 4, "26e0fc07ca5fe2b1428def3c4d1369ce4c83200d7989c8af9a8fb587094e5ba6"],
  [32, 24, 12, "cc171be9667200549726ee8e1b2d7694f90d90f184c9cc27721ba9e629089d62"]
] as const) {
  test(`bundled ffmpeg preserves monochrome luma and alpha for ${width}x${height}/${count} frames`, async () => {
    const size = width * height;
    const input = Buffer.from(Array.from({ length: size * 4 * count }, (_, offset) => {
      const pixel = offset % size;
      const plane = Math.floor(offset / size) % 4;
      return plane === 1 || plane === 2 ? 0 :
        (13 * (pixel % width) + 29 * Math.floor(pixel / width) + 37 * Math.floor(offset / (size * 4)) + 53 * plane) % 256;
    }));
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "yuva444p",
          "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in",
          "-vf", "monochrome=cb=-1:cr=-1:size=1:high=0", "-fps_mode", "passthrough",
          "-pix_fmt", "yuva444p", "-bitexact", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, input.length);
      assert.equal(createHash("sha256").update(output).digest("hex"), hash);
      const expected = Buffer.from(input);
      for (let frame = 0; frame < count; frame++) expected.fill(128, (frame * 4 + 1) * size, (frame * 4 + 3) * size);
      assert.deepEqual(output, expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}
