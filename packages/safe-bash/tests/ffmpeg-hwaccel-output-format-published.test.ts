import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2-static preserves both 8x8 yuv420p frames, bytes 0 through 191.
const input = Buffer.from(Array.from({ length: 192 }, (_, index) => index));

test("bundled ffmpeg accepts a hardware output format for software rawvideo", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input);
  let stdout = "", stderr = "", reserved = 0, checks = 0;
  const result = await createFfmpegCommand({ limits: { maxOutputBytes: 131072 } }).execute({
    command: "ffmpeg",
    args: ["-y", "-hwaccel_output_format", "yuv420p", "-f", "rawvideo", "-video_size", "8x8",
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
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  assert.ok(checks > 0);
  assert.equal(reserved, 0);
});
