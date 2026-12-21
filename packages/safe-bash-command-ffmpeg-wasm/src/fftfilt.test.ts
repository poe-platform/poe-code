import assert from "node:assert/strict";
import { before, test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";
import fixtures from "./fixtures/fftfilt.json" with { type: "json" };

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Recorded FFmpeg 7.0.2 output for moving rectangles and textured gray frames.
for (const fixture of fixtures) {
  test(`fftfilt matches every native byte through EOF: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.inputDeflate, "base64"));
    const expected = inflateSync(Buffer.from(fixture.outputDeflate, "base64"));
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
    assert.equal(output.length, input.length);
    assert.equal(output.findIndex((byte, index) => byte !== expected[index]), -1, "first mismatched output byte");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}

test("fftfilt rejects memory admission before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = fixtures[0]!;
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.inputDeflate, "base64")));
  await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
  const reason = new Error("fftfilt memory refused");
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

test("fftfilt cancels an active stream and releases admitted memory", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = fixtures[0]!;
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.inputDeflate, "base64")));
  const args = ["-stream_loop", "-1", ...fixture.args.slice(0, -1), "pipe:1"];
  const controller = new AbortController();
  const reason = new Error("stop fftfilt");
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

test("fftfilt enforces output limits and releases admitted memory", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = fixtures[0]!;
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.inputDeflate, "base64")));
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

test("fftfilt honors execution budget exhaustion during output", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = fixtures[0]!;
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.inputDeflate, "base64")));
  const reason = new Error("fftfilt processing budget exhausted");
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

test("fftfilt retains small transforms, high-depth planes and weight expressions", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  for (const [width, height, format, bytesPerPixel, value, gain] of [
    [2, 2, "gray", 1, 250, 4],
    [3, 5, "gray", 1, 20, 4],
    [7, 9, "gray", 1, 20, 4],
    [16, 8, "gray16le", 2, 10000, 1024],
    [8, 16, "yuv444p", 3, 20, 4]
  ] as const) {
    const input = Buffer.alloc(width * height * bytesPerPixel * 2, value);
    if (format === "gray16le") for (let i = 0; i < input.length; i += 2) input.writeUInt16LE(value, i);
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-y", "-v", "error", "-f", "rawvideo", "-pixel_format", format,
        "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in",
        "-vf", "fftfilt=dc_Y=4:weight_Y='1+eq(N,1)':eval=frame",
        "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, input.length);
    const step = format === "gray16le" ? 2 : 1;
    for (let i = 0; i < output.length; i += step) {
      const sample = step === 2 ? output.readUInt16LE(i) : output[i];
      const expected = Math.min(step === 2 ? 65535 : 255, value * (i < output.length / 2 ? 1 : 2) + gain);
      assert.equal(sample, expected, `${format} ${width}x${height} byte ${i}`);
    }
  }
});

test("fftfilt preserves each 4 fps timestamp through the terminal frame", async t => {
  const fixture = fixtures.at(-1)!;
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.inputDeflate, "base64")));
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: [...fixture.args.slice(0, -2), "framehash", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const lines = new TextDecoder().decode(await readFuseFile(fs, "/out")).trim().split("\n");
  assert.ok(lines.includes("#tb 0: 1/4"));
  const frames = lines.filter(line => !line.startsWith("#"));
  assert.equal(frames.length, fixture.frames);
  for (const [index, frame] of frames.entries()) {
    assert.deepEqual(frame.split(",").slice(0, 5).map(Number), [0, index, index, 1, fixture.width * fixture.height]);
  }
});
