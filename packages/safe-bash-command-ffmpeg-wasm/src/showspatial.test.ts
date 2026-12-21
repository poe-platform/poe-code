import assert from "node:assert/strict";
import { before, test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";
import fixtures from "./fixtures/showspatial.json" with { type: "json" };

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Recorded FFmpeg 7.0.2 RGB24 bytes from stereo PCM.
// Native reference execution stays outside CI.
for (const fixture of fixtures) for (const drain of [false, true]) {
  test(`${fixture.name} matches native pixels and frame count (drain=${drain})`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = gunzipSync(Buffer.from(fixture.input, "base64"));
    const expected = gunzipSync(Buffer.from(drain ? fixture.drained : fixture.native, "base64"));
    await writeFuseFile(fs, "/in", input);
    const args = [...fixture.args];
    if (drain) args.splice(args.indexOf("-frames:v"), 2);
    let stderr = "";
    let reserved = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
    assert.equal(output.length, expected.length);
    assert.equal(Buffer.compare(output, expected), 0, "native RGB24 bytes");
    assert.equal(Buffer.compare(Buffer.from(await readFuseFile(fs, "/in")), input), 0);
  });
}

const args = ["-v", "error", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
  "-filter_complex", "[0:a]showspatial=size=128x96:win_size=1024[v]",
  "-map", "[v]", "-pix_fmt", "rgb24", "-bitexact", "-f", "rawvideo", "/out"];

for (const limits of [{ maxInputBytes: 100 }, { maxFileBytes: 100 }, { maxOperations: 1 }]) {
  test(`showspatial preserves ${Object.keys(limits)[0]}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", new Uint8Array(8192));
    let stderr = "";
    const result = await createFfmpegCommand({ limits }).execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.notEqual(result.exitCode, 0);
    assert.match(stderr, /limit exceeded/);
  });
}

test("showspatial admits memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", new Uint8Array(8192));
  const reason = new Error("showspatial memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`showspatial stops active processing on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", new Uint8Array(8192));
    const controller = new AbortController();
    const reason = new Error(`stop showspatial: ${stop}`);
    let reserved = 0;
    let writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", ...args.slice(0, -1), "pipe:1"],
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

for (const windowSize of [1536, 4096]) {
  test(`showspatial retains the ${windowSize}-sample FFT window`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", gunzipSync(Buffer.from(fixtures[2]!.input, "base64")));
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: [...args.slice(0, -1).map(arg =>
        arg === "[0:a]showspatial=size=128x96:win_size=1024[v]"
          ? `[0:a]showspatial=size=128x96:win_size=${windowSize}[v]` : arg), "-frames:v", "1", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal((await readFuseFile(fs, "/out")).length, 128 * 96 * 3);
  });
}
