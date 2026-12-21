import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg random preserves every gray frame with native seeded order", async () => {
  const size = 32 * 32;
  const input = Buffer.alloc(size * 8);
  for (let n = 0; n < 8; n++) {
    for (let y = 4; y < 28; y++) input.fill(200, n * size + y * 32 + 4 + n, n * size + y * 32 + 28);
  }
  // Recorded FFmpeg 7.0.2 order, including the final buffered frames.
  const order = [0, 1, 2, 4, 3, 6, 7, 5];
  const expected = Buffer.concat(order.map(n => input.subarray(n * size, (n + 1) * size)));
  const fs = createMemoryFuseFileSystem();
  let reserved = 0;
  try {
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "gray",
        "-video_size", "32x32", "-framerate", "4", "-i", "/in", "-vf", "random=frames=2:seed=42",
        "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    assert.equal(reserved, 0);
  } finally {
    await fs.destroy();
  }
});
