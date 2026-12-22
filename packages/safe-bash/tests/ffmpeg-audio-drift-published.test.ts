import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Ordinary PCM from the FFmpeg 7.0.2 recording; this does not test drift correction.
const input = Buffer.from("000010050b0ada0e6913a417791bd71eb021f823a425ad260f27c926db254a24", "hex");
const expected = Buffer.from("0000880206056d07b409d20bbc0d6c0fd810fc11d212561388136413ee122512", "hex");

for (const threshold of ["0.1", "0.01"]) {
  test(`bundled ffmpeg accepts adrift_threshold=${threshold} without changing filtered PCM`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "", checks = 0, reserved = 0, peak = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "1",
        "-i", "/in", "-adrift_threshold", threshold, "-af", "volume=0.5", "-t", "1.7", "-f", "s16le", "/out"],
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
    assert.ok(checks > 0);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}

for (const stop of ["cpu", "memory", "cancel"]) {
  test(`bundled audio drift option preserves ${stop} admission and existing output`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/out", Buffer.from("KEEP"));
    const reason = new Error(`stop audio drift: ${stop}`);
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "1",
        "-i", "/in", "-adrift_threshold", "0.01", "-af", "volume=0.5", "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: stop === "cancel" ? AbortSignal.abort(reason) : AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
      checkBudget() { if (stop === "cpu") throw reason; },
      memoryBudget: { reserve() { if (stop === "memory") throw reason; return () => {}; } }
    })), error => error === reason);
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "KEEP");
  });
}
