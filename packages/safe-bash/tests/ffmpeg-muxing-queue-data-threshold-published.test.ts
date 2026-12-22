import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2: two 96-byte yuv420p frames pass through unchanged.
// This fixture establishes option acceptance, not delayed-stream queue behavior.
const input = Buffer.from(Array.from({ length: 192 }, (_, index) => index % 96));

for (const threshold of ["8192", "0"]) {
  test(`bundled ffmpeg accepts a ${threshold}-byte muxing queue data threshold`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stdout = "", stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand({ limits: { maxOutputBytes: 131072 } }).execute({
      command: "ffmpeg",
      args: ["-y", "-f", "rawvideo", "-video_size", "8x8", "-pixel_format", "yuv420p",
        "-framerate", "2", "-i", "/in", "-muxing_queue_data_threshold", threshold, "-f", "rawvideo", "/out"],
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
}
