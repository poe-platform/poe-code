import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2-static output: two continuous 8x8 YUV420P frames.
test("bundled ffmpeg accepts a DTS error threshold and retains both rawvideo frames", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = Uint8Array.from({ length: 192 }, (_, i) => i % 96);
  await writeFuseFile(fs, "/in", input);
  let stderr = "", stdout = "", checks = 0, reserved = 0;
  const result = await createFfmpegCommand({ limits: { maxOutputBytes: 131072 } }).execute({
    command: "ffmpeg",
    args: ["-y", "-dts_error_threshold", "5", "-f", "rawvideo", "-video_size", "8x8",
      "-pixel_format", "yuv420p", "-framerate", "2", "-i", "/in", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    checkBudget() { checks++; },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout, "");
  assert.deepEqual(await readFuseFile(fs, "/out"), input);
  assert.deepEqual(await readFuseFile(fs, "/in"), input);
  assert.ok(checks > 0);
  assert.equal(reserved, 0);
});
