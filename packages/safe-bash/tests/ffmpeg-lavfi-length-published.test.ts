import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 RGB24 samples; no native executable runs in tests.
// YUV SMPTE bars use scalar conversion in Wasm; x86 SIMD differs by up to two levels.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-lavfi-length.json.gz", import.meta.url))).toString()) as {
  args: string[]; width: number; height: number; frames: number; nativeHex: string; scalarHex?: string;
}[];

for (const { args, width, height, frames, nativeHex, scalarHex } of cases) {
  test(`bundled ${args[5]} generates all five requested frames beyond one second`, async t => {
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
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, width * height * frames * 3);
    const expected = Buffer.from(scalarHex ?? nativeHex, "hex");
    assert.equal(output.findIndex((byte, index) => byte !== expected[index]), -1, "first differing native byte");
    if (scalarHex) {
      const x86 = Buffer.from(nativeHex, "hex");
      assert.equal(output.findIndex((byte, index) => Math.abs(byte - x86[index]!) > 2), -1,
        "first byte outside native SIMD rounding tolerance");
    }
    assert.ok(checks > 1);
    assert.ok(peak >= output.length);
    assert.equal(reserved, 0);
  });
}

for (const bound of ["d", "duration", "input", "output", "two frames", "four frames"]) {
  test(`bundled lavfi respects the shorter ${bound} bound`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const reference = cases[1]!;
    const args = [...reference.args];
    const frames = bound === "four frames" ? 4 : 2;
    if (bound === "d" || bound === "duration") args[5] += `:${bound}=0.5`;
    else if (bound === "input") args.splice(4, 0, "-t", "0.5");
    else if (bound === "output") args.splice(6, 0, "-t", "0.5");
    else args[7] = String(frames);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")),
      Buffer.from(reference.nativeHex, "hex").subarray(0, reference.width * reference.height * frames * 3));
  });
}

test("bundled lavfi admits memory before allocating the worker", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("lavfi memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(createFfmpegCommand().execute({
    command: "ffmpeg", args: cases[0]!.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() { assert.fail("diagnostic after memory rejection"); } },
    memoryBudget: { reserve(bytes) { assert.ok(bytes > 0); throw reason; } }
  }), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled lavfi stops ongoing generation on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const controller = new AbortController(), reason = new Error(`lavfi ${stop}`);
    let reserved = 0, written = 0;
    const args = [...cases[1]!.args];
    args[7] = "100";
    args[args.length - 1] = "pipe:1";
    await assert.rejects(createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {},
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stderr: { async write() {} },
      stdout: { async write(bytes) {
        assert.ok(reserved > 0);
        written += bytes.length;
        if (stop === "cancel") controller.abort(reason);
      } },
      checkBudget() { if (stop === "budget" && written > 0) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    }), error => error === reason);
    assert.ok(written > 0 && written < 100 * 64 * 48 * 3);
    assert.equal(reserved, 0);
  });
}

test("bundled lavfi bounds cumulative generated RGB output", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const frameSize = 64 * 48 * 3;
  let written = 0, stderr = "";
  const result = await createFfmpegCommand({ limits: { maxOutputBytes: frameSize * 2 - 1 } }).execute({
    command: "ffmpeg", args: [...cases[1]!.args.slice(0, -1), "pipe:1"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { written += bytes.length; } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("limit exceeded"), stderr);
  assert.equal(written, frameSize);
});
