import assert from "node:assert/strict";
import { before, test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";
import fixtures from "./fixtures/ssim360-padding.json" with { type: "json" };

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// FFmpeg 7.0.2 recordings: rotated 2x3 cube maps with independent face padding.
for (const fixture of fixtures) {
  for (const { option, padding, stats } of fixture.cases) {
    test(`ssim360 ${fixture.size} matches ${option}=${padding}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = inflateSync(Buffer.from(fixture.input, "base64"));
      const reference = inflateSync(Buffer.from(fixture.reference, "base64"));
      await writeFuseFile(fs, "/in", input);
      await writeFuseFile(fs, "/in2", reference);
      const options = ["-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", fixture.size, "-framerate", "4"];
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", ...options, "-i", "/in", ...options, "-i", "/in2",
          "-filter_complex", `[0:v][1:v]ssim360=stats_file=stats:use_tape=1:ref_projection=c2x3:main_projection=c2x3:ref_stereo=mono:main_stereo=mono:${option}=${padding}[out]`,
          "-map", "[out]", "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "framecrc", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) {
          reserved += bytes;
          peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), fixture.expectedFramecrc);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/stats")), stats);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), reference);
      assert.ok(checks > 1);
      assert.ok(peak >= 512 * 1024 * 1024);
      assert.equal(reserved, 0);
    });
  }
}

// Loop both inputs so cancellation interrupts active sampling, before EOF.
const repeatedArgs = ["-v", "error", ...["/in", "/in2"].flatMap(path => [
  "-stream_loop", "-1", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", fixtures[0]!.size,
  "-framerate", "4", "-i", path]),
"-filter_complex", "[0:v][1:v]ssim360=stats_file=-:use_tape=1:ref_projection=c2x3:main_projection=c2x3:ref_stereo=mono:main_stereo=mono:ref_pad=0.1[out]",
"-map", "[out]", "-f", "null", "-"];

test("ssim360 admits scratch and report memory before worker allocation", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("ssim360 memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: repeatedArgs, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("report after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`ssim360 stops active sampling on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixtures[0]!.input, "base64")));
    await writeFuseFile(fs, "/in2", inflateSync(Buffer.from(fixtures[0]!.reference, "base64")));
    const controller = new AbortController();
    const reason = new Error(`stop ssim360: ${stop}`);
    let reserved = 0, writes = 0, checks = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: repeatedArgs, fs, cwd: "/", env: {},
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(new TextDecoder().decode(bytes).includes("n:"));
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      stderr: { async write() {} },
      checkBudget() { checks++; if (stop === "budget" && writes) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.ok(writes > 0);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}

test("ssim360 bounds report output", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixtures[0]!.input, "base64")));
  await writeFuseFile(fs, "/in2", inflateSync(Buffer.from(fixtures[0]!.reference, "base64")));
  let stderr = "", written = 0;
  const result = await createFfmpegCommand({ limits: { maxOutputBytes: 16 } }).execute({
    command: "ffmpeg", args: repeatedArgs, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write(bytes) { written += bytes.length; } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("limit exceeded"), stderr);
  assert.ok(written <= 16);
});
