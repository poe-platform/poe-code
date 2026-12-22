import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { before, test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";
import fixture from "./fixtures/signature-detection.json" with { type: "json" };

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// FFmpeg 7.0.2 recordings: a shared 40-frame pattern, repeated to 120 and 240 frames.
const pattern = inflateSync(Buffer.from(fixture.pattern, "base64"));
const primary = Buffer.concat([pattern, pattern, pattern]);
const secondary = Buffer.concat([primary, primary]);

function args(filter: string): string[] {
  return ["-v", "info", ...["/in", "/in2"].flatMap(path => [
    "-f", "rawvideo", "-pixel_format", "yuv420p", "-video_size", "128x128",
    "-framerate", "30", "-i", path
  ]), "-filter_complex", filter, "-fps_mode", "passthrough", "-pix_fmt", "yuv420p", "-f", "rawvideo", "/out"];
}

for (const { filter, messages } of fixture.cases) {
  test(`paired signature matches native detection: ${filter}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", primary);
    await writeFuseFile(fs, "/in2", secondary);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: args(filter), fs, cwd: "/", env: {},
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
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(output, primary);
    assert.equal(createHash("sha256").update(output).digest("hex"), fixture.outputSha256);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), primary);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), secondary);
    assert.deepEqual(stderr.split("\n").filter(line => line.includes("matching"))
      .map(line => line.slice(line.indexOf("] ") + 2)), messages);
    assert.ok(checks > 1);
    assert.ok(peak >= 512 * 1024 * 1024);
    assert.equal(reserved, 0);
  });
}

test("paired signature admits descriptor memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("signature memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, values) { allocations++; return Reflect.construct(target, values); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: args(fixture.cases[1]!.filter), fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`paired signature stops active processing on ${stop} and releases descriptors`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", primary);
    await writeFuseFile(fs, "/in2", secondary);
    const controller = new AbortController();
    const reason = new Error(`stop signature: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: [...args(fixture.cases[1]!.filter).slice(0, -1), "pipe:1"],
      fs, cwd: "/", env: {},
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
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

test("paired signature bounds exported descriptors and releases memory", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", primary);
  await writeFuseFile(fs, "/in2", secondary);
  let stderr = "", reserved = 0;
  const result = await createFfmpegCommand({ limits: { maxFileBytes: 512 } }).execute({
    command: "ffmpeg",
    args: [...args(`${fixture.cases[1]!.filter}:filename=/signature%d:format=binary`).slice(0, -2), "null", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.notEqual(result.exitCode, 0);
  assert.match(stderr, /file write limit exceeded/);
  assert.ok((await readFuseFile(fs, "/signature0")).length <= 512);
  assert.equal(reserved, 0);
});
