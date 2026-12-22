import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import cases from "./fixtures/ffmpeg-framerate-eof.json" with { type: "json" };

// FFmpeg 7.0.2 recordings, checked against two native runs. Standalone framerate
// flushes seven frames; downstream fps consumes its EOF ticks and emits only six.
// Cover an intervening settb, source_fps, and eleven input frames converted back
// to 24000/1001 (ten output frames), including raw pixels and framecrc timestamps.
for (const row of cases) {
  test(`bundled framerate forwards EOF: ${row.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(row.input, "base64"));
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: row.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), inflateSync(Buffer.from(row.expected, "base64")));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}

for (const stop of ["output", "cancel", "budget"]) {
  test(`bundled framerate/fps preserves ${stop} limits`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const row = cases.find(row => row.name === "rate/24000/5/interp-pass/rawvideo")!;
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(row.input, "base64")));
    const controller = new AbortController();
    const reason = new Error(`stop framerate/fps: ${stop}`);
    let reserved = 0, writes = 0, bytesWritten = 0, stderr = "";
    const execution = Promise.resolve(createFfmpegCommand({
      limits: stop === "output" ? { maxOutputBytes: 256 } : {}
    }).execute({
      command: "ffmpeg", args: ["-v", "error", "-stream_loop", "-1", ...row.args.slice(2, -1), "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        bytesWritten += bytes.length;
        if (stop === "cancel") controller.abort(reason);
      } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    }));
    if (stop === "output") {
      assert.notEqual((await execution).exitCode, 0);
      assert.ok(stderr.includes("output limit exceeded"), stderr);
      assert.ok(bytesWritten <= 256);
    } else {
      await assert.rejects(execution, error => error === reason);
      assert.equal(writes, 1);
    }
    assert.equal(reserved, 0);
  });
}
