import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 retains these two continuous 8x8 yuv420p frames byte for byte.
// This establishes option acceptance, not correction of timestamp discontinuities.
test("bundled ffmpeg accepts -dts_delta_threshold without changing continuous rawvideo", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = Uint8Array.from({ length: 192 }, (_, i) => i % 96);
  await writeFuseFile(fs, "/in", input);
  let stdout = "", stderr = "", checks = 0, reserved = 0;
  const context = {
    command: "ffmpeg",
    args: ["-y", "-dts_delta_threshold", "5", "-f", "rawvideo", "-video_size", "8x8",
      "-pixel_format", "yuv420p", "-framerate", "2", "-i", "/in", "-f", "rawvideo", "/out"],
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
  assert.deepEqual(await readFuseFile(fs, "/out"), input);
  assert.deepEqual(await readFuseFile(fs, "/in"), input);
  assert.ok(checks > 0);
  assert.equal(reserved, 0);

  stderr = "";
  const limited = await createFfmpegCommand({ limits: { maxFileBytes: 191 } }).execute(context);
  assert.notEqual(limited.exitCode, 0);
  assert.ok(stderr.includes("Media file write limit exceeded"), stderr);
  assert.equal(reserved, 0);

  const cancelled = new Error("cancel timestamp threshold conversion");
  await assert.rejects(async () => createFfmpegCommand().execute({ ...context, signal: AbortSignal.abort(cancelled) }), error => error === cancelled);
  const cpuLimit = new Error("CPU limit");
  await assert.rejects(async () => createFfmpegCommand().execute({ ...context, checkBudget() { throw cpuLimit; } }), error => error === cpuLimit);
  const memoryLimit = new Error("memory limit");
  await assert.rejects(async () => createFfmpegCommand().execute({ ...context,
    memoryBudget: { reserve() { throw memoryLimit; } }
  }), error => error === memoryLimit);
  assert.deepEqual(await readFuseFile(fs, "/in"), input);
  assert.equal(reserved, 0);
});
