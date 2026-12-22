import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-export-mvs.json" with { type: "json" };

// Twelve 64x64 H.264 P/B frames in Matroska; fixed single-thread FFmpeg 7.0.2 recordings.
const input = inflateSync(Buffer.from(fixture.input, "base64"));
const outputArgs = ["-vf", "codecview=mv=pf+bf+bb", "-fps_mode", "passthrough",
  "-pix_fmt", "yuv420p", "-bitexact", "-f", "rawvideo"];

for (const { flags2, output } of fixture.cases) {
  test(`bundled H.264 decoder preserves motion-vector export with flags2=${flags2}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "info", "-threads", "1", "-flags2", flags2, "-i", "/in", ...outputArgs, "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const actual = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(actual.length, 73728);
    const expected = inflateSync(Buffer.from(output, "base64"));
    assert.ok(actual.equals(expected), `${actual.filter((byte, i) => byte !== expected[i]).length} bytes differ`);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 0);
    assert.equal(reserved, 0);
  });
}

test("bundled flags2 applies only to the following input", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input);
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-threads", "1", "-flags2", "+export_mvs", "-i", "/in", "-threads", "1", "-i", "/in",
      "-map", "0:v", ...outputArgs, "/export", "-map", "1:v", ...outputArgs, "/plain"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  for (const [index, path] of ["/plain", "/export"].entries()) {
    assert.deepEqual(Buffer.from(await readFuseFile(fs, path)),
      inflateSync(Buffer.from(fixture.cases[index]!.output, "base64")));
  }
});

for (const limit of [1, 1024 * 1024]) {
  test(`motion export rejects a ${limit}-byte memory budget before worker allocation`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    const reason = new Error("motion export memory budget");
    let allocations = 0;
    t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
      construct(target, args) { allocations++; return Reflect.construct(target, args); }
    }));
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-flags2", "+export_mvs", "-i", "/in", ...outputArgs, "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected output"); } },
      stderr: { async write() {} },
      memoryBudget: { reserve(bytes) { assert.ok(bytes > limit); throw reason; } }
    })), error => error === reason);
    assert.equal(allocations, 0);
  });
}

for (const stop of ["cancel", "budget"]) {
  test(`active motion export stops on ${stop} and releases decoder memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    const controller = new AbortController(), reason = new Error(`stop motion export: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", "-flags2", "+export_mvs", "-i", "/in", ...outputArgs, "pipe:1"],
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
    })), error => error === reason);
    assert.equal(writes, 1);
    assert.equal(reserved, 0);
  });
}
