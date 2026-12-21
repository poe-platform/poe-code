import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg preserves regular grayscale frames through dejudder", async () => {
  const input = Buffer.alloc(64 * 48 * 8);
  for (let n = 0; n < 8; n++) {
    for (let y = 4; y < 44; y++) input.fill(200, n * 3072 + y * 64 + 4 + n, n * 3072 + y * 64 + 60);
  }
  // Recorded FFmpeg 7.0.2 output, including frames beyond the default cycle.
  assert.equal(createHash("sha256").update(input).digest("hex"), "9ac14020b386ad8b8b1adda24e47f7c7982f314c56d34e9001d1b491c5a63370");
  const fs = createMemoryFuseFileSystem();
  let reserved = 0;
  try {
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "gray",
        "-video_size", "64x48", "-framerate", "4", "-i", "/in", "-vf", "dejudder=cycle=4",
        "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
    assert.equal(reserved, 0);
  } finally {
    await fs.destroy();
  }
});
