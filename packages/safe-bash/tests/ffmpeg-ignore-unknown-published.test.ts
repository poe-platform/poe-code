import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg accepts -ignore_unknown without changing known rawvideo frames", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  // FFmpeg 7.0.2 recording: two identical 8×8 yuv420p frames pass through unchanged.
  const input = Uint8Array.from({ length: 192 }, (_, i) => i % 96);
  await writeFuseFile(fs, "/in", input);
  let stderr = "", reserved = 0, checks = 0;
  const context = {
    command: "ffmpeg",
    args: ["-y", "-ignore_unknown", "-f", "rawvideo", "-video_size", "8x8", "-pixel_format", "yuv420p",
      "-framerate", "2", "-i", "/in", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { assert.equal(bytes.length, 0); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    checkBudget() { checks++; },
    memoryBudget: { reserve(bytes: number) { reserved += bytes; return () => { reserved -= bytes; }; } }
  };
  const result = await createFfmpegCommand().execute(context);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(fs, "/out"), input);
  assert.deepEqual(await readFuseFile(fs, "/in"), input);
  assert.ok(checks > 0);
  assert.equal(reserved, 0);

  stderr = "";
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
  const reason = new Error("stop ignoring unknown streams");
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

test("bundled ffmpeg ignores an unknown AVI stream while retaining the known audio", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  // Recorded 312-byte AVI: unknown stream 0 contains ABCD, PCM stream 1 contains eight samples.
  const input = Buffer.from(
    "5249464630010000415649204c495354f40000006864726c61766968380000007d000000803e0000000000000000000008000000000000000200000040000000" +
    "0000000000000000000000000000000000000000000000004c495354440000007374726c73747268380000007a7a7a7a7a7a7a7a000000000000000000000000" +
    "0100000001000000000000000400000040000000ffffffff0100000000000000000000004c4953545c0000007374726c73747268380000006175647300000000" +
    "00000000000000000000000001000000401f0000000000000800000040000000ffffffff020000000000000000000000737472661000000001000100401f0000" +
    "803e0000020010004c495354280000006d6f7669303077620400000041424344303177621000000048f430f818fc0000e803d007b80ba00f", "hex");
  await writeFuseFile(fs, "/in", input);
  let stderr = "";
  const context = {
    command: "ffmpeg",
    args: ["-v", "error", "-y", "-i", "/in", "-map", "0", "-c", "copy", "-f", "wav", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  };
  const rejected = await createFfmpegCommand().execute(context);
  assert.equal(rejected.exitCode, 234, stderr);
  assert.ok(stderr.includes("Cannot map stream #0:0 - unsupported type."), stderr);

  stderr = "";
  const accepted = await createFfmpegCommand().execute({ ...context, args: ["-ignore_unknown", ...context.args] });
  assert.equal(accepted.exitCode, 0, stderr);
  const output = Buffer.from(await readFuseFile(fs, "/out"));
  // Compare stable WAV format and PCM chunks; the encoder metadata varies by FFmpeg build.
  assert.equal(output.toString("ascii", 0, 4), "RIFF");
  assert.equal(output.toString("ascii", 8, 12), "WAVE");
  const chunks = new Map<string, Buffer>();
  for (let offset = 12; offset + 8 <= output.length;) {
    const length = output.readUInt32LE(offset + 4);
    chunks.set(output.toString("ascii", offset, offset + 4), output.subarray(offset + 8, offset + 8 + length));
    offset += 8 + length + (length % 2);
  }
  assert.equal(chunks.get("fmt ")?.toString("hex"), "01000100401f0000803e000002001000");
  assert.equal(chunks.get("data")?.toString("hex"), "48f430f818fc0000e803d007b80ba00f");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
});
