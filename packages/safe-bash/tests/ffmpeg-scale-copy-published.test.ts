import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 output: six textured YUV444P frames at 4 fps.
// Identity scaling retains every Y, U and V byte for both dimension aliases.
const references = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-scale-copy.json.gz", import.meta.url
))).toString()) as {
  size: number;
  inputHex: string;
  expectedHex: string;
  filters: string[];
}[];

for (const reference of references) for (const filter of reference.filters) {
  test(`bundled identity scale preserves ${reference.size}x${reference.size} YUV444P with ${filter}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(reference.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p",
        "-video_size", `${reference.size}x${reference.size}`, "-framerate", "4", "-i", "/in",
        "-vf", filter, "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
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
    const expected = Buffer.from(reference.expectedHex, "hex");
    assert.equal(output.length, 6 * reference.size ** 2 * 3);
    assert.deepEqual(expected, input);
    assert.equal(output.findIndex((byte, index) => byte !== expected[index]), -1, "first differing recorded byte");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(peak >= 512 * 1024 * 1024, "admits the bounded heap including frame buffers");
    assert.equal(reserved, 0);
    assert.ok(checks > 1);
  });
}

const args = ["-y", "-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p",
  "-video_size", "8x8", "-framerate", "4", "-i", "/in", "-vf", "scale=h=ih:width=iw",
  "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-f", "rawvideo", "/out"];

test("bundled identity scale bounds input before retaining frames", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = Buffer.from(references[0]!.inputHex, "hex");
  await writeFuseFile(fs, "/in", input);
  await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
  let stderr = "", reserved = 0;
  const result = await createFfmpegCommand({ limits: { maxInputBytes: input.length - 1 } }).execute({
    command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() { assert.fail("output after input rejection"); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.equal(result.exitCode, 1, stderr);
  assert.ok(stderr.includes("Media input limit exceeded"), stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "KEEP");
  assert.equal(reserved, 0);
});

test("bundled identity scale admits memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Buffer.from(references[0]!.inputHex, "hex"));
  await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
  const reason = new Error("scale memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, values) { allocations++; return Reflect.construct(target, values); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "KEEP");
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled identity scale stops between frames on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(references[0]!.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    const controller = new AbortController();
    const reason = new Error(`stop scale: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: [...args.slice(0, -1), "-flush_packets", "1", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.deepEqual(Buffer.from(bytes), input.subarray(0, 8 * 8 * 3), "first complete unchanged frame");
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
