import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-maskedclamp.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 outputs for three ordered grayscale inputs.
for (const fixture of fixtures) {
  test(`bundled FFmpeg preserves gray pixels and frame order for ${fixture.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    let checks = 0;
    try {
      for (const [path, input] of Object.entries(fixture.files)) {
        await writeFuseFile(fs, `/${path}`, inflateSync(Buffer.from(input, "base64")));
      }
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: fixture.args,
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), inflateSync(Buffer.from(fixture.expected, "base64")));
      for (const [path, input] of Object.entries(fixture.files)) {
        assert.deepEqual(Buffer.from(await readFuseFile(fs, `/${path}`)), inflateSync(Buffer.from(input, "base64")));
      }
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}

for (const limits of [{ maxInputBytes: 100 }, { maxFileBytes: 100 }, { maxOperations: 1 }]) {
  test(`bundled maskedclamp enforces ${Object.keys(limits)[0]}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = fixtures[0]!;
    for (const [path, input] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, `/${path}`, inflateSync(Buffer.from(input, "base64")));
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

test("bundled maskedclamp reserves memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("maskedclamp memory refused");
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
  test(`bundled maskedclamp stops active processing on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = fixtures[0]!;
    for (const [path, input] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, `/${path}`, inflateSync(Buffer.from(input, "base64")));
    }
    const controller = new AbortController();
    const reason = new Error(`stop maskedclamp: ${stop}`);
    let reserved = 0;
    let writes = 0;
    const args = fixture.args.slice(0, -1).flatMap(arg => arg === "-i" ? ["-stream_loop", "-1", arg] : [arg]);
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: [...args, "pipe:1"], fs, cwd: "/", env: {},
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

test("bundled maskedclamp clips both bounds using graph pad order", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  // Two 4x2 frames: include values below, within, and above distinct per-pixel bounds.
  const source = Buffer.from([0, 60, 100, 180, 255, 90, 50, 150, 30, 0, 120, 255, 80, 60, 100, 140]);
  const lower = Buffer.from([50, 40, 100, 80, 20, 30, 50, 60, 40, 20, 100, 0, 90, 30, 80, 100]);
  const upper = Buffer.from([150, 70, 110, 120, 200, 80, 100, 150, 50, 40, 110, 200, 100, 60, 90, 130]);
  const expected = Buffer.from([50, 60, 100, 120, 200, 80, 50, 150, 40, 20, 110, 200, 90, 60, 90, 130]);
  await writeFuseFile(fs, "/0", lower);
  await writeFuseFile(fs, "/1", upper);
  await writeFuseFile(fs, "/2", source);
  const raw = ["-f", "rawvideo", "-pixel_format", "gray", "-video_size", "4x2", "-framerate", "4"];
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", ...raw, "-i", "/0", ...raw, "-i", "/1", ...raw, "-i", "/2",
      "-filter_complex", "[2:v][0:v][1:v]maskedclamp[v]", "-map", "[v]", "-fps_mode", "passthrough",
      "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
});
