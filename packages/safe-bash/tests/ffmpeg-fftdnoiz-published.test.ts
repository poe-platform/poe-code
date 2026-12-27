import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import cases from "./fixtures/fftdnoiz.json" with { type: "json" };

// Recorded FFmpeg 7.0.2, one filter thread. Both byte arrays use zlib/base64.
// Match that thread count: overlapping in-place blocks depend on slice order.
// Textured frames also need a writable copy: decoder-held references select
// the native separate-output path, whose exact recording is sharedOutput.
for (const fixture of cases) {
  test(`bundled fftdnoiz matches every native byte and drains ${fixture.name}`, async () => {
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    const expected = inflateSync(Buffer.from(fixture.output, "base64"));
    const fs = createMemoryFuseFileSystem();
    const args = [...fixture.args];
    if (fixture.sharedOutput) args[args.indexOf("-vf") + 1] = `copy,${args[args.indexOf("-vf") + 1]}`;
    let reserved = 0, checks = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-filter_threads", "1", ...args], fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, fixture.width * fixture.height * fixture.frames);
      assert.equal(output.findIndex((value, i) => value !== expected[i]), -1, "first differing byte");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}

// Native FFmpeg 8.0.1: split retains a reference and selects separate output.
// Without copy or split, decoder ownership can select either path per frame.
for (const shared of [false, true]) {
  test(`bundled fftdnoiz matches native frames with ${shared ? "shared" : "decoder"} ownership`, async t => {
    const fixture = cases[3]!;
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    const direct = inflateSync(Buffer.from(fixture.output, "base64"));
    assert.ok(fixture.sharedOutput);
    const separate = inflateSync(Buffer.from(fixture.sharedOutput, "base64"));
    await writeFuseFile(fs, "/in", input);
    const args = [...fixture.args];
    if (shared) {
      const index = args.indexOf("-vf");
      args.splice(index, 2, "-filter_complex",
        `split=2[a][b];[a]${args[index + 1]}[out];[b]nullsink`, "-map", "[out]");
    }
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-filter_threads", "1", "-filter_complex_threads", "1", ...args], fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, direct.length);
    if (shared) assert.deepEqual(output, separate);
    else {
      const size = fixture.width * fixture.height;
      for (let start = 0; start < output.length; start += size) {
        const frame = output.subarray(start, start + size);
        assert.ok(frame.equals(direct.subarray(start, start + size)) ||
          frame.equals(separate.subarray(start, start + size)), `frame ${start / size}: native ownership output`);
      }
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}

test("bundled fftdnoiz accepts unchanged textured arguments with default threading", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = cases[3]!;
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const output = await readFuseFile(fs, "/out");
  assert.equal(output.length, 11520);
  assert.equal(output[0], 65);
});

test("bundled fftdnoiz preserves all five timestamps at four frames per second", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = cases[3]!;
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
  const args = [...fixture.args];
  args[args.indexOf("-vf") + 1] += ",showinfo";
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(Array.from(stderr.matchAll(/\bn:\s*(\d+)\s+pts:\s*(\d+)\s+pts_time:([\d.]+)/g),
    match => match.slice(1)), [["0", "0", "0"], ["1", "1", "0.25"], ["2", "2", "0.5"], ["3", "3", "0.75"], ["4", "4", "1"]]);
});

test("bundled fftdnoiz admits memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = cases[0]!;
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
  await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
  const reason = new Error("fftdnoiz memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-y", ...fixture.args], fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } }, stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes > 0); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "KEEP");
});

for (const mode of ["cancel", "CPU budget"]) {
  test(`bundled fftdnoiz stops an active stream on ${mode} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = cases[0]!;
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
    const args = ["-stream_loop", "-1", ...fixture.args.slice(0, -1), "pipe:1"];
    const controller = new AbortController(), reason = new Error(`fftdnoiz ${mode}`);
    let reserved = 0, writes = 0, checks = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {},
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (mode === "cancel") controller.abort(reason);
      } },
      stderr: { async write() {} },
      checkBudget() { checks++; if (mode === "CPU budget" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.equal(writes, 1);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}

for (const limits of [{ maxInputBytes: 1 }, { maxOutputBytes: 1024 }]) {
  test(`bundled fftdnoiz retains ${Object.keys(limits)[0]}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = cases[0]!;
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
    let stderr = "", reserved = 0, written = 0;
    const result = await createFfmpegCommand({ limits }).execute({
      command: "ffmpeg", args: [...fixture.args.slice(0, -1), "pipe:1"], fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write(bytes) { written += bytes.length; } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 1, stderr);
    assert.match(stderr, /limit exceeded/);
    assert.ok(written <= (limits.maxOutputBytes ?? 0));
    assert.equal(reserved, 0);
  });
}
