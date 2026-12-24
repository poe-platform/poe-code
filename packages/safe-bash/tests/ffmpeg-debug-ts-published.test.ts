import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg traces rawvideo input timestamps without changing media", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  // FFmpeg 7.0.2 recording: two identical 8×8 yuv420p frames, time base 1/2.
  const input = Uint8Array.from({ length: 192 }, (_, i) => i % 96);
  await writeFuseFile(fs, "/in", input);
  let stderr = "", reserved = 0, checks = 0;
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg",
    args: ["-y", "-debug_ts", "-f", "rawvideo", "-video_size", "8x8", "-pixel_format", "yuv420p",
      "-framerate", "2", "-i", "/in", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    checkBudget() { checks++; },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(fs, "/out"), input);
  assert.deepEqual(await readFuseFile(fs, "/in"), input);
  assert.ok(checks > 0);
  assert.equal(reserved, 0);
  // Ignore diagnostic addresses and later stages; compare demuxer packet fields.
  assert.deepEqual(stderr.split("\n").filter(line => line.includes("demuxer -> "))
    .map(line => line.slice(line.indexOf("demuxer -> "))), [
    "demuxer -> ist_index:0:0 type:video pkt_pts:0 pkt_pts_time:0 pkt_dts:0 pkt_dts_time:0 duration:1 duration_time:0.5",
    "demuxer -> ist_index:0:0 type:video pkt_pts:1 pkt_pts_time:0.5 pkt_dts:1 pkt_dts_time:0.5 duration:1 duration_time:0.5"
  ]);
});

test("bundled ffmpeg retains limits and cancellation with -debug_ts", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Uint8Array.from({ length: 192 }, (_, i) => i % 96));
  let stderr = "", reserved = 0;
  const context = {
    command: "ffmpeg",
    args: ["-y", "-debug_ts", "-f", "rawvideo", "-video_size", "8x8", "-pixel_format", "yuv420p",
      "-framerate", "2", "-i", "/in", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes: number) { reserved += bytes; return () => { reserved -= bytes; }; } }
  };
  const limited = await createFfmpegCommand({ limits: { maxFileBytes: 64 } }).execute(context);
  assert.notEqual(limited.exitCode, 0);
  assert.ok(stderr.includes("file write limit exceeded"), stderr);
  assert.ok((await readFuseFile(fs, "/out")).length <= 64);
  assert.equal(reserved, 0);

  stderr = "";
  const quiet = await createFfmpegCommand({ limits: { maxOutputBytes: 64 } }).execute(context);
  assert.notEqual(quiet.exitCode, 0);
  assert.ok(stderr.includes("output limit exceeded"), stderr);
  assert.equal(reserved, 0);

  const sentinel = new TextEncoder().encode("keep");
  await writeFuseFile(fs, "/out", sentinel);
  const reason = new Error("stop timestamp tracing");
  for (const guard of [
    { signal: AbortSignal.abort(reason) },
    { checkBudget() { throw reason; } },
    { memoryBudget: { reserve() { throw reason; } } }
  ]) {
    await assert.rejects(async () => createFfmpegCommand().execute({ ...context, ...guard }), error => error === reason);
    assert.deepEqual(await readFuseFile(fs, "/out"), sentinel);
    assert.equal(reserved, 0);
  }
});
