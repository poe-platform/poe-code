import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import recordings from "./fixtures/ffmpeg-huesaturation.json" with { type: "json" };

// Recorded FFmpeg 7.0.2: three RGB24 frames at each size, neutral and +0.4
// saturation at default strength. Compare every channel, including clipping.
for (const recording of recordings) {
  const filter = recording.args[recording.args.indexOf("-vf") + 1]!;
  const size = recording.args[recording.args.indexOf("-video_size") + 1]!;
  test(`bundled ${filter} matches recorded RGB24 output at ${size}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(recording.input, "base64"));
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: recording.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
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
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(output, inflateSync(Buffer.from(recording.output, "base64")));
    assert.equal(output.length, input.length);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    if (filter.endsWith("=0")) assert.deepEqual(output, input);
    else {
      assert.deepEqual([...output.subarray(0, 3)], [9, 83, 157]);
      assert.notDeepEqual(output, input);
    }
    assert.ok(peak >= 512 * 1024 * 1024, "admits the runtime heap, frames and filter scratch");
    assert.ok(checks > 1, "checks execution budget while processing");
    assert.equal(reserved, 0, "releases runtime memory");
  });
}

test("bundled huesaturation rejects memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("huesaturation memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(async () => createFfmpegCommand().execute({
    command: "ffmpeg", args: recordings[1]!.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  }), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled huesaturation stops active processing on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const recording = recordings[1]!;
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(recording.input, "base64")));
    const controller = new AbortController();
    const reason = new Error(`stop huesaturation: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(async () => createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", ...recording.args.slice(0, -1), "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      stderr: { async write() {} },
      checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    }), error => error === reason);
    assert.equal(writes, 1);
    assert.equal(reserved, 0);
  });
}
