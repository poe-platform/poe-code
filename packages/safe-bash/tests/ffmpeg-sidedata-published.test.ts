import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-sidedata.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 commands and bytes; reference execution stays outside CI.
for (const fixture of fixtures) {
  test(`bundled sidedata retains every native frame through EOF: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    const expected = inflateSync(Buffer.from(fixture.expected, "base64"));
    await writeFuseFile(fs, "/in", input);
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
    const [width, height] = fixture.args[fixture.args.indexOf("-video_size") + 1]!.split("x").map(Number);
    assert.equal(output.length / (width! * height!), Number(fixture.name.split("/")[1]));
    assert.equal(output.length, input.length);
    assert.equal(output.length, expected.length);
    assert.equal(output.findIndex((value, index) => value !== expected[index]), -1, "first differing native byte");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}

test("bundled sidedata rejects memory admission before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = fixtures[0]!;
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
  await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
  const reason = new Error("sidedata memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-y", ...fixture.args], fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes > 0); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "KEEP");
});

test("bundled sidedata cancels an active stream and releases admitted memory", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = fixtures[0]!;
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
  const args = ["-stream_loop", "-1", ...fixture.args.slice(0, -1), "pipe:1"];
  const controller = new AbortController();
  const reason = new Error("stop sidedata");
  let reserved = 0;
  let checks = 0;
  let writes = 0;
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args, fs, cwd: "/", env: {},
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
    stdin: (async function* () {})(),
    stdout: { async write(bytes) {
      assert.ok(bytes.length > 0);
      assert.ok(reserved > 0);
      writes++;
      controller.abort(reason);
    } },
    stderr: { async write() {} }, checkBudget() { checks++; },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  })), error => error === reason);
  assert.equal(writes, 1);
  assert.ok(checks > 1);
  assert.equal(reserved, 0);
});

test("bundled sidedata enforces output limits and releases admitted memory", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = fixtures[0]!;
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
  let stderr = "";
  let reserved = 0;
  let written = 0;
  const result = await createFfmpegCommand({ limits: { maxOutputBytes: 1024 } }).execute({
    command: "ffmpeg", args: [...fixture.args.slice(0, -1), "pipe:1"], fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write(bytes) { written += bytes.length; } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.equal(result.exitCode, 1);
  assert.match(stderr, /output limit exceeded/);
  assert.ok(written <= 1024);
  assert.equal(reserved, 0);
});

test("bundled sidedata honors execution budget exhaustion during output", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = fixtures[0]!;
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
  const reason = new Error("sidedata processing budget exhausted");
  let running = false;
  let reserved = 0;
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-stream_loop", "-1", ...fixture.args.slice(0, -1), "pipe:1"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() { running = true; } },
    stderr: { async write() {} }, checkBudget() { if (running) throw reason; },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  })), error => error === reason);
  assert.ok(running);
  assert.equal(reserved, 0);
});
