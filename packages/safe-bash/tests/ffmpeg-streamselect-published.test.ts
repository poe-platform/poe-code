import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-streamselect.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 output for gray and three-input YUV444P streams at 4 fps.
for (const fixture of [...fixtures, {
  ...fixtures[0]!,
  name: "streamselect/reversed-inputs",
  args: fixtures[0]!.args.map(arg => arg === "[0:v][1:v]streamselect=inputs=2:map=1[v]"
    ? "[1:v][0:v]streamselect=inputs=2:map=1[v]" : arg),
  expected: fixtures[0]!.files["0"]!
}]) {
  test(`bundled ${fixture.name} matches every native byte through EOF`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const [name, input] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, `/${name}`, inflateSync(Buffer.from(input, "base64")));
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
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    const expected = inflateSync(Buffer.from(fixture.expected, "base64"));
    assert.equal(output.length, expected.length);
    assert.equal(Buffer.compare(output, expected), 0, "native plane bytes in frame order");
    for (const [name, input] of Object.entries(fixture.files)) {
      assert.deepEqual(Buffer.from(await readFuseFile(fs, `/${name}`)), inflateSync(Buffer.from(input, "base64")));
    }
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}

for (const limits of [{ maxInputBytes: 100 }, { maxFileBytes: 100 }]) {
  test(`bundled streamselect enforces ${Object.keys(limits)[0]}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = fixtures[0]!;
    for (const [name, input] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, `/${name}`, inflateSync(Buffer.from(input, "base64")));
    }
    let stderr = "";
    let reserved = 0;
    const result = await createFfmpegCommand({ limits }).execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 1);
    assert.match(stderr, /limit exceeded/);
    assert.equal(reserved, 0);
  });
}

test("bundled streamselect admits memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("streamselect memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: fixtures[0]!.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled streamselect stops active processing on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = fixtures[0]!;
    for (const [name, input] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, `/${name}`, inflateSync(Buffer.from(input, "base64")));
    }
    const controller = new AbortController();
    const reason = new Error(`stop streamselect: ${stop}`);
    let reserved = 0;
    let writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: [...fixture.args.slice(0, -1), "pipe:1"],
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

test("bundled streamselect preserves six frame timestamps at 4 fps", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = fixtures[2]!;
  for (const [name, input] of Object.entries(fixture.files)) {
    await writeFuseFile(fs, `/${name}`, inflateSync(Buffer.from(input, "base64")));
  }
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: [...fixture.args.slice(0, -3), "-f", "framecrc", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const lines = new TextDecoder().decode(await readFuseFile(fs, "/out")).trim().split("\n");
  assert.ok(lines.includes("#tb 0: 1/4"));
  assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line =>
    line.split(",").slice(0, 5).map(Number)
  ), Array.from({ length: 6 }, (_, index) => [0, index, index, 1, 32 * 32]));
});
