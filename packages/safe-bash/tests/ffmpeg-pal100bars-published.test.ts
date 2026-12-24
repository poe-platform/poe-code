import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import cases from "./fixtures/ffmpeg-pal100bars.json" with { type: "json" };

// FFmpeg 7.0.2 recordings, stored losslessly as one row per static pattern.
// Wasm matches -cpuflags 0; x86 SIMD RGB conversion differs by up to two levels.
for (const { args, width, height, frames, rowHex, x86RowHex } of cases) {
  test(`bundled PAL100 matches every native sample at ${width}x${height}, ${frames} frames`, async t => {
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
    const expected = Buffer.from(rowHex.repeat(height * frames), "hex");
    assert.equal(output.findIndex((byte, index) => byte !== expected[index]), -1, "first differing native byte");
    const x86 = Buffer.from(x86RowHex.repeat(height * frames), "hex");
    assert.equal(output.findIndex((byte, index) => Math.abs(byte - x86[index]!) > 2), -1,
      "first byte outside native SIMD rounding tolerance");
    assert.ok(checks > 1, "generation must keep consulting the caller budget");
    assert.ok(peak >= output.length);
    assert.equal(reserved, 0);
  });
}

test("bundled PAL100 preserves native YUV samples before RGB conversion", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = cases[2]!;
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: fixture.args.map(arg => arg === "rgb24" ? "yuv420p" : arg),
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const output = await readFuseFile(fs, "/out");
  assert.equal(output.length, fixture.width * fixture.height * fixture.frames * 1.5);
  assert.equal(createHash("sha256").update(output).digest("hex"), fixture.yuv420pSha256);
});

test("bundled PAL100 admits memory before allocating the worker", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("PAL100 memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(async () => createFfmpegCommand().execute({
    command: "ffmpeg", args: cases[0]!.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() { assert.fail("diagnostic after memory rejection"); } },
    memoryBudget: { reserve(bytes) { assert.ok(bytes > 0); throw reason; } }
  }), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled PAL100 stops ongoing generation on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const controller = new AbortController(), reason = new Error(`PAL100 ${stop}`);
    let reserved = 0, bytes = 0;
    await assert.rejects(async () => createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", "pal100bars=size=128x96:rate=25",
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
