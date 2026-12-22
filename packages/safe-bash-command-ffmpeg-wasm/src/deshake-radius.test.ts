import assert from "node:assert/strict";
import { before, test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";
import fixture from "./fixtures/deshake-radius.json" with { type: "json" };

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Recorded FFmpeg 7.0.2 video and motion CSV for four 96x48 YUV444P frames.
// Both comparisons share the same rx=16:ry=4 baseline.
for (const sample of fixture.cases) {
  test(`deshake reserves search margins before voting: ${sample.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.inputDeflate, "base64"));
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, checks = 0;
    const write = fs.write!;
    fs.write = async (ino, fh, offset, bytes, options) => {
      assert.ok(reserved >= input.length * 2 + Buffer.byteLength(sample.motionCsv));
      return write(ino, fh, offset, bytes, options);
    };
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: sample.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 96 * 48 * 3 * 4);
    assert.deepEqual(output, inflateSync(Buffer.from(sample.outputDeflate, "base64")));
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/motion.csv")), sample.motionCsv);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}

test("deshake charges the motion CSV against the file write limit", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = inflateSync(Buffer.from(fixture.inputDeflate, "base64"));
  await writeFuseFile(fs, "/in", input);
  let stderr = "", reserved = 0;
  // The video alone fits; its motion CSV must also count toward the limit.
  const result = await createFfmpegCommand({ limits: { maxFileBytes: input.length } }).execute({
    command: "ffmpeg", args: fixture.cases[0]!.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.equal(result.exitCode, 1);
  assert.match(stderr, /file write limit exceeded/);
  assert.equal(reserved, 0);
});

test("deshake admits memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.inputDeflate, "base64")));
  const reason = new Error("deshake memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: fixture.cases[0]!.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});

test("deshake propagates CPU budget exhaustion during processing and releases memory", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.inputDeflate, "base64")));
  const reason = new Error("deshake processing budget exhausted");
  let reserved = 0, writes = 0;
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: [...fixture.cases[0]!.args.slice(0, -1), "pipe:1"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(),
    stdout: { async write() { assert.ok(reserved > 0); writes++; } },
    stderr: { async write() {} },
    checkBudget() { if (writes > 0) throw reason; },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  })), error => error === reason);
  assert.equal(writes, 1);
  assert.equal(reserved, 0);
});
