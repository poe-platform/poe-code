import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-vidstabtransform-keep.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: six 96x64 gray frames with ASCII motion records.
test("bundled vidstabtransform keeps corrected borders instead of filling black", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
  for (const [path, text] of Object.entries(fixture.files)) await writeFuseFile(fs, path, new TextEncoder().encode(text));
  const outputs: Buffer[] = [];
  for (const recording of fixture.cases) {
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-y", ...recording.args], fs, cwd: "/", env: {},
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
    assert.deepEqual(output, inflateSync(Buffer.from(recording.expected, "base64")), recording.name);
    assert.ok(checks > 1, "meter processing");
    assert.ok(peak > 0, "reserve runtime memory");
    assert.equal(reserved, 0, "release runtime memory");
    outputs.push(output);
  }
  const [black, keep] = outputs;
  assert.ok(black && keep);
  assert.notDeepEqual(keep, black);
  for (const [frame, start, end] of [[2, 92, 96], [5, 0, 2]] as const) {
    for (let y = 0; y < 64; y++) for (let x = start; x < end; x++) {
      const offset = frame * 96 * 64 + y * 96 + x;
      assert.equal(black[offset], 0);
      assert.equal(keep[offset], keep[offset - 96 * 64], "reuse the previous corrected frame");
    }
  }
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), inflateSync(Buffer.from(fixture.input, "base64")));
  for (const [path, text] of Object.entries(fixture.files)) {
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, path)), text);
  }
});

for (const limits of [{ maxInputBytes: 96 * 64 * 6 }, { maxFileBytes: 100 }, { maxOperations: 5 }]) {
  test(`bundled crop=keep enforces ${Object.keys(limits)[0]}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
    for (const [path, text] of Object.entries(fixture.files)) await writeFuseFile(fs, path, new TextEncoder().encode(text));
    let stderr = "";
    const result = await createFfmpegCommand({ limits }).execute({
      command: "ffmpeg", args: fixture.cases[1]!.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.notEqual(result.exitCode, 0);
    assert.match(stderr, /limit exceeded/);
  });
}

test("bundled crop=keep admits memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
  for (const [path, text] of Object.entries(fixture.files)) await writeFuseFile(fs, path, new TextEncoder().encode(text));
  const reason = new Error("crop=keep memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: fixture.cases[1]!.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled crop=keep stops active processing on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
    for (const [path, text] of Object.entries(fixture.files)) await writeFuseFile(fs, path, new TextEncoder().encode(text));
    const controller = new AbortController();
    const reason = new Error(`stop crop=keep: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", ...fixture.cases[1]!.args.slice(0, -1), "pipe:1"],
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
