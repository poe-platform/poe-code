import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2-static: -copytb 1 preserves both 96-byte rawvideo frames.
// This raw output does not establish container timestamp behavior.
test("bundled ffmpeg accepts demuxer time base selection for rawvideo stream copy", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = Buffer.from(Array.from({ length: 192 }, (_, i) => i % 96));
  await writeFuseFile(fs, "/in", input);
  let stdout = "", stderr = "", reserved = 0, checks = 0;
  const context = {
    command: "ffmpeg",
    args: ["-y", "-f", "rawvideo", "-video_size", "8x8", "-pixel_format", "yuv420p",
      "-framerate", "2", "-i", "/in", "-copytb", "1", "-c", "copy", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    checkBudget() { checks++; },
    memoryBudget: { reserve(bytes: number) { reserved += bytes; return () => { reserved -= bytes; }; } }
  };
  const result = await createFfmpegCommand({ limits: { maxOutputBytes: 131072 } }).execute(context);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout, "");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  assert.ok(checks > 0);
  assert.equal(reserved, 0);

  stderr = "";
  const limited = await createFfmpegCommand({ limits: { maxOutputBytes: 100 } }).execute(context);
  assert.notEqual(limited.exitCode, 0);
  assert.ok(stderr.includes("limit exceeded"), stderr);
  assert.equal(reserved, 0);

  const reason = new Error("cancel stream copy");
  await assert.rejects(async () => createFfmpegCommand().execute({ ...context, signal: AbortSignal.abort(reason) }), error => error === reason);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  assert.equal(reserved, 0);
});
