import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 RGB24 output, with default x86 flags and -cpuflags 0.
// Wasm matches the scalar conversion; x86 SIMD rounding differs by up to two levels.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-smptehdbars.json.gz", import.meta.url))).toString()) as {
  args: string[]; width: number; height: number; frames: number; nativeHex: string; scalarHex: string;
}[];

for (const { args, width, height, frames, nativeHex, scalarHex } of cases) {
  test(`bundled SMPTE HD matches native RGB24 at ${width}x${height}, ${frames} frames`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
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
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, width * height * frames * 3);
    const expected = Buffer.from(scalarHex, "hex");
    assert.equal(output.findIndex((byte, index) => byte !== expected[index]), -1, "first differing scalar byte");
    const x86 = Buffer.from(nativeHex, "hex");
    assert.equal(output.findIndex((byte, index) => Math.abs(byte - x86[index]!) > 2), -1,
      "first byte outside native SIMD rounding tolerance");
    assert.ok(checks > 1, "generation must keep consulting the caller budget");
    assert.ok(peak >= output.length);
    assert.equal(reserved, 0);
  });
}

// Keep the original FFmpeg 7.0.2 YUV420P fixtures independent of RGB conversion.
for (const [width, hash] of [
  [140, "a2ac881295661dcca2859af0b2ce9e26254bb623fe8a01eee4c1b732c2e6118f"],
  [64, "2499295b555cc27b24002a5fb898b196aa83ef961e9e8e4a0a8026b33de67e4e"]
] as const) {
  test(`bundled SMPTE HD preserves native ${width}x48 YUV420P samples`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", `smptehdbars=s=${width}x48:r=1:d=1`,
        "-pix_fmt", "yuv420p", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/out");
    assert.equal(output.length, width * 48 * 1.5);
    assert.equal(createHash("sha256").update(output).digest("hex"), hash);
  });
}

test("bundled SMPTE HD admits memory before allocating the worker", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("SMPTE HD memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(createFfmpegCommand().execute({
    command: "ffmpeg", args: cases[0]!.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() { assert.fail("diagnostic after memory rejection"); } },
    memoryBudget: { reserve(bytes) { assert.ok(bytes > 0); throw reason; } }
  }), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled SMPTE HD stops ongoing generation on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const controller = new AbortController(), reason = new Error(`SMPTE HD ${stop}`);
    let reserved = 0, bytes = 0;
    await assert.rejects(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", "smptehdbars=size=128x96:rate=25",
        "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stderr: { async write() {} },
      stdout: { async write(chunk) {
        assert.ok(reserved > 0);
        bytes += chunk.length;
        if (stop === "cancel") controller.abort(reason);
      } },
      checkBudget() { if (stop === "budget" && bytes > 0) throw reason; },
      memoryBudget: { reserve(size) { reserved += size; return () => { reserved -= size; }; } }
    }), error => error === reason);
    assert.ok(bytes > 0, "generation must start before interruption");
    assert.equal(reserved, 0);
  });
}

test("bundled SMPTE HD charges generated RGB bytes across frames", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const frameSize = 32 * 24 * 3;
  let written = 0, stderr = "";
  const result = await createFfmpegCommand({ limits: { maxOutputBytes: frameSize * 2 - 1 } }).execute({
    command: "ffmpeg", args: [...cases[0]!.args.slice(0, -1), "pipe:1"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { written += bytes.length; } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("limit exceeded"), stderr);
  assert.equal(written, frameSize, "admit the first frame and reject the next before writing it");
});
