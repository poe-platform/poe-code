import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// First 32 mono PCM16 samples and volume=0.5 output recorded with FFmpeg 7.0.2.
// Local input verifies option admission, not concurrent queue performance.
const input = Buffer.from(
  "000010050b0ada0e6913a417791bd71eb021f823a425ad260f27c926db254a241b22" +
  "5a1f111c4e182314a10fdb0ae605d800c6fbc6f6eff154ed09e922e5afe1", "hex");
const expected = Buffer.from(
  "0000880206056d07b409d20bbc0d6c0fd810fc11d212561388136413ee1225120e11" +
  "ad0f080e270c120ad0076e05f3026c00e3fd63fbf8f8aaf684f491f2d8f0", "hex");

for (const size of [1, 2]) {
  test(`bundled ffmpeg accepts input thread_queue_size=${size} for local PCM`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "", checks = 0, reserved = 0, peak = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-y", "-thread_queue_size", String(size),
        "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in", "-af", "volume=0.5",
        "-t", "1.7", "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 0);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}

for (const stop of ["cpu", "memory", "cancel"]) {
  test(`bundled ffmpeg thread queue preserves ${stop} admission and output`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/out", Buffer.from("KEEP"));
    const reason = new Error(`stop thread queue: ${stop}`);
    const controller = new AbortController();
    if (stop === "cancel") controller.abort(reason);
    let reserved = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-y", "-thread_queue_size", "2",
        "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in", "-af", "volume=0.5",
        "-t", "1.7", "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
      checkBudget() { if (stop === "cpu") throw reason; },
      memoryBudget: { reserve(bytes) {
        if (stop === "memory") throw reason;
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    })), error => error === reason);
    assert.equal(reserved, 0);
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "KEEP");
  });
}
