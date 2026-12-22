import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-asidedata-replaygain.json" with { type: "json" };

// Recorded FFmpeg 7.0.2: the same tagged mono FLAC produces 256 PCM16 samples
// for REPLAYGAIN selection and no samples for MATRIXENCODING selection.
for (const expected of fixture.cases) {
  test(`bundled ${expected.args[6]} selects decoded FLAC side data`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand({ limits: { memoryBytes: 64 * 1024 * 1024 } }).execute({
      command: "ffmpeg", args: expected.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, expected.exitCode, stderr);
    assert.equal(stderr, expected.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(expected.outputHex, "hex"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.ok(peak > 0 && peak < 65 * 1024 * 1024);
    assert.equal(reserved, 0);
  });
}

for (const stop of ["cancel", "CPU", "memory"] as const) {
  test(`bundled ReplayGain selection respects ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
    const controller = new AbortController();
    const reason = new Error(`stop ReplayGain selection: ${stop}`);
    let reserved = 0, written = 0;
    const result = createFfmpegCommand({ limits: { memoryBytes: 64 * 1024 * 1024 } }).execute({
      command: "ffmpeg", args: [...fixture.cases[0]!.args.slice(0, -1), "pipe:1"], fs, cwd: "/", env: {},
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(reserved > 0);
        written += bytes.length;
        controller.abort(reason);
      } },
      stderr: { async write() {} },
      checkBudget() { if (stop === "CPU") throw reason; },
      memoryBudget: { reserve(bytes) {
        if (stop === "memory") throw reason;
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    });
    await assert.rejects(Promise.resolve(result), error => error === reason);
    assert.equal(written, stop === "cancel" ? 512 : 0);
    assert.equal(reserved, 0);
  });
}
