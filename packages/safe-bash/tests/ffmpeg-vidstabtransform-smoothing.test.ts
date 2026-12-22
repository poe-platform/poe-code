import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-vidstabtransform-smoothing.json" with { type: "json" };

// FFmpeg 7.0.2 recordings cover smoothing=0 and smoothing=2 with avg/gauss,
// including the first and last frames where the smoothing window is truncated.
for (const recording of fixture.cases) {
  test(`bundled vidstabtransform matches native smoothing: ${recording.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    await writeFuseFile(fs, "/in", input);
    for (const [path, text] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, path, new TextEncoder().encode(text));
    }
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
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    const expected = inflateSync(Buffer.from(recording.expected, "base64"));
    assert.equal(output.length, 96 * 64 * 6);
    assert.equal(output.findIndex((value, index) => value !== expected[index]), -1, "first differing native byte");
    assert.ok(checks > 1, "meter processing");
    assert.ok(peak > 0, "reserve runtime memory");
    assert.equal(reserved, 0, "release runtime memory");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    for (const [path, text] of Object.entries(fixture.files)) {
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, path)), text);
    }
  });
}

test("smoothing charges the transform file against the input limit", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = inflateSync(Buffer.from(fixture.input, "base64"));
  await writeFuseFile(fs, "/in", input);
  for (const [path, text] of Object.entries(fixture.files)) {
    await writeFuseFile(fs, path, new TextEncoder().encode(text));
  }
  let stderr = "", reserved = 0;
  const result = await createFfmpegCommand({ limits: { maxInputBytes: input.length } }).execute({
    command: "ffmpeg", args: fixture.cases[2]!.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("input limit exceeded"), stderr);
  assert.equal(reserved, 0);
});

test("smoothing admits memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("smoothing memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: fixture.cases[2]!.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});

for (const [index, stop] of [[1, "cancel"], [2, "budget"]] as const) {
  test(`smoothing stops active processing on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
    for (const [path, text] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, path, new TextEncoder().encode(text));
    }
    const controller = new AbortController();
    const reason = new Error(`stop smoothing: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", ...fixture.cases[index]!.args.slice(0, -1), "pipe:1"],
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
