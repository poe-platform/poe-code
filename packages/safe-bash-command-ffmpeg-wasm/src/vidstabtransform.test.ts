import assert from "node:assert/strict";
import { before, test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";
import fixtures from "./fixtures/vidstabtransform.json" with { type: "json" };

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Recorded FFmpeg 7.0.2 outputs using binary vidstabdetect motion files.
for (const fixture of fixtures) {
  test(`vidstabtransform matches every native byte: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const [name, bytes] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, "/" + name, inflateSync(Buffer.from(bytes, "base64")));
    }
    let stderr = "";
    let reserved = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const expected = inflateSync(Buffer.from(fixture.expected, "base64"));
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, expected.length);
    assert.equal(output.findIndex((value, index) => value !== expected[index]), -1, "first differing native byte");
    for (const [name, bytes] of Object.entries(fixture.files)) {
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/" + name)), inflateSync(Buffer.from(bytes, "base64")));
    }
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}

// Raw input alone fits; reading the motion file must also consume the input budget.
for (const limits of [{ maxInputBytes: 64 * 48 * 4 }, { maxFileBytes: 100 }]) {
  test(`vidstabtransform enforces ${Object.keys(limits)[0]}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = fixtures[0]!;
    for (const [name, bytes] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, "/" + name, inflateSync(Buffer.from(bytes, "base64")));
    }
    let stderr = "";
    const result = await createFfmpegCommand({ limits }).execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.notEqual(result.exitCode, 0);
    assert.match(stderr, /limit exceeded/);
  });
}

test("vidstabtransform admits memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = fixtures[0]!;
  for (const [name, bytes] of Object.entries(fixture.files)) {
    await writeFuseFile(fs, "/" + name, inflateSync(Buffer.from(bytes, "base64")));
  }
  const reason = new Error("vidstabtransform memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`vidstabtransform stops active processing on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = fixtures[0]!;
    for (const [name, bytes] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, "/" + name, inflateSync(Buffer.from(bytes, "base64")));
    }
    const controller = new AbortController();
    const reason = new Error(`stop vidstabtransform: ${stop}`);
    let reserved = 0;
    let writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", ...fixture.args.slice(0, -1), "pipe:1"],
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

test("vidstabtransform rejects a missing virtual motion file", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = fixtures[0]!;
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.files.in, "base64")));
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.notEqual(result.exitCode, 0);
  assert.match(stderr, /cannot open input file/);
});
