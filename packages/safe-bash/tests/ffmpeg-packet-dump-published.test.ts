import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Stable packet records and unchanged media bytes recorded with FFmpeg 7.0.2.
const input = Buffer.from(Array.from({ length: 192 }, (_, i) => i % 96));
const records = "stream #0:\n  keyframe=1\n  duration=0.500\n  dts=0.000  pts=0.000\n  size=96\n" +
  "stream #0:\n  keyframe=1\n  duration=0.500\n  dts=0.500  pts=0.500\n  size=96\n";

test("bundled ffmpeg dumps input packet timing and size while preserving media and limits", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input);
  let stdout = "", stderr = "", reserved = 0, checks = 0;
  const context = {
    command: "ffmpeg",
    args: ["-y", "-dump", "-f", "rawvideo", "-video_size", "8x8", "-pixel_format", "yuv420p",
      "-framerate", "2", "-i", "/in", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    checkBudget() { checks++; },
    memoryBudget: { reserve(bytes: number) { reserved += bytes; return () => { reserved -= bytes; }; } }
  };
  const result = await createFfmpegCommand({ limits: { maxOutputBytes: 131072 } }).execute(context);
  assert.equal(result.exitCode, 0, stderr);
  assert.ok(stderr.split("\n").filter(line => line !== "Press [q] to stop, [?] for help").join("\n").includes(records), stderr);
  assert.equal(stderr.split("stream #0:\n").length - 1, 2, stderr);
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

  const reason = new Error("cancel packet dump");
  await assert.rejects(async () => createFfmpegCommand().execute({ ...context, signal: AbortSignal.abort(reason) }), error => error === reason);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  assert.equal(reserved, 0);
});
