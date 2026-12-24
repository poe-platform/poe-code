import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2-static: -find_stream_info preserves both 8x8 YUV420P
// frames byte-for-byte. This fully described input establishes flag acceptance.
const input = Buffer.from(Array.from({ length: 192 }, (_, i) => i % 96));

test("bundled ffmpeg accepts -find_stream_info on explicitly described rawvideo", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input);
  let stdout = "", stderr = "", reserved = 0, peak = 0, checks = 0;
  const context = {
    command: "ffmpeg",
    args: ["-y", "-find_stream_info", "-f", "rawvideo", "-video_size", "8x8", "-pixel_format", "yuv420p",
      "-framerate", "2", "-i", "/in", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    checkBudget() { checks++; },
    memoryBudget: { reserve(bytes: number) {
      reserved += bytes;
      peak = Math.max(peak, reserved);
      return () => { reserved -= bytes; };
    } }
  };
  const result = await createFfmpegCommand().execute(context);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout, "");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  assert.ok(checks > 0);
  assert.ok(peak > 0);
  assert.equal(reserved, 0);

  stderr = "";
  const limited = await createFfmpegCommand({ limits: { maxFileBytes: input.length - 1 } }).execute(context);
  assert.notEqual(limited.exitCode, 0);
  assert.match(stderr, /limit exceeded/);
  assert.equal(reserved, 0);

  const reason = new Error("cancel stream discovery");
  await assert.rejects(async () => createFfmpegCommand().execute({ ...context, signal: AbortSignal.abort(reason) }),
    error => error === reason);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  assert.equal(reserved, 0);
});
