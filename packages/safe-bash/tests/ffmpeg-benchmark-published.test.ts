import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg emits its final benchmark without changing raw video", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  // FFmpeg 7.0.2 recording: two identical 8×8 yuv420p frames pass through unchanged.
  const input = Uint8Array.from({ length: 192 }, (_, i) => i % 96);
  await writeFuseFile(fs, "/in", input);
  let stderr = "", reserved = 0, checks = 0;
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg",
    args: ["-y", "-benchmark", "-f", "rawvideo", "-video_size", "8x8", "-pixel_format", "yuv420p",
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
  const records = stderr.trimEnd().split("\n").filter(line => line.startsWith("bench:"));
  assert.equal(records.length, 2, stderr);
  const times = records[0]!.slice("bench: ".length).split(" ");
  assert.equal(times.length, 3);
  for (const [index, name] of ["utime", "stime", "rtime"].entries()) {
    const field = times[index]!;
    assert.ok(field.startsWith(`${name}=`) && field.endsWith("s"), field);
    const value = Number(field.slice(name.length + 1, -1));
    assert.ok(Number.isFinite(value) && value >= 0, field);
  }
  assert.ok(records[1]!.startsWith("bench: maxrss=") && records[1]!.endsWith("KiB"), records[1]);
  const maxrss = Number(records[1]!.slice("bench: maxrss=".length, -3));
  assert.ok(Number.isInteger(maxrss) && maxrss >= 0, records[1]);
  assert.ok(stderr.trimEnd().endsWith(records.join("\n")), stderr);
});

test("bundled ffmpeg retains output limits and cancellation with -benchmark", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Uint8Array.from({ length: 192 }, (_, i) => i % 96));
  let stderr = "", reserved = 0;
  const context = {
    command: "ffmpeg",
    args: ["-y", "-benchmark", "-f", "rawvideo", "-video_size", "8x8", "-pixel_format", "yuv420p",
      "-framerate", "2", "-i", "/in", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes: number) { reserved += bytes; return () => { reserved -= bytes; }; } }
  };
  const result = await createFfmpegCommand({ limits: { maxFileBytes: 64 } }).execute(context);
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("file write limit exceeded"), stderr);
  assert.ok((await readFuseFile(fs, "/out")).length <= 64);
  assert.equal(reserved, 0);
  await writeFuseFile(fs, "/out", new TextEncoder().encode("keep"));
  const reason = new Error("cancel benchmark");
  await assert.rejects(async () => createFfmpegCommand().execute({ ...context, signal: AbortSignal.abort(reason) }), error => error === reason);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "keep");
  assert.equal(reserved, 0);
});
