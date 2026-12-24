import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-afireqsrc.json" with { type: "json" };

for (const taps of [64, 256, 1024]) {
  test(`bundled afireqsrc emits the ${taps}-tap linear-phase unity impulse`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "";
    let reserved = 0;
    let peak = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i",
        `afireqsrc=preset=custom:bands='0 4000':gains='0 0':taps=${taps}:sample_rate=8000:nb_samples=32:phase=linear`,
        "-f", "s16le", "/out"],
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
    const expected = new Uint8Array(taps * 2);
    new DataView(expected.buffer).setInt16(taps, 32767, true);
    assert.deepEqual(await readFuseFile(fs, "/out"), expected);
    assert.ok(checks > 1);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}

// Compact FFmpeg 7.0.2 recordings, including interpolation and phase changes.
for (const { source, samples } of fixtures.cases) {
  test(`bundled afireqsrc matches non-flat coefficients: ${source}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", source, "-f", "f32le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, samples.length * 4);
    for (let i = 0; i < samples.length; i++) {
      // Scalar Wasm and native SIMD FFTs can differ in their last float bits.
      assert.ok(Math.abs(output.readFloatLE(i * 4) - samples[i]!) < 2e-6, `coefficient ${i}`);
    }
  });
}

test("bundled afireqsrc preserves output when memory admission fails", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const existing = new Uint8Array([1, 2, 3]);
  await writeFuseFile(fs, "/out", existing);
  const reason = new Error("memory budget exhausted");
  await assert.rejects(async () => createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-y", "-f", "lavfi", "-i", "afireqsrc=taps=64", "-f", "s16le", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
    memoryBudget: { reserve(bytes) {
      assert.ok(bytes >= 512 * 1024 * 1024);
      throw reason;
    } }
  }), error => error === reason);
  assert.deepEqual(await readFuseFile(fs, "/out"), existing);
});

test("bundled afireqsrc enforces the output file size limit and releases memory", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let stderr = "";
  let reserved = 0;
  const result = await createFfmpegCommand({ limits: { maxFileBytes: 64 } }).execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", "afireqsrc=taps=256", "-f", "s16le", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.notEqual(result.exitCode, 0);
  assert.match(stderr, /limit exceeded/);
  assert.equal(reserved, 0);
});

test("bundled afireqsrc stream copy preserves coefficients and the requested frame limit", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i",
      "afireqsrc=p=custom:b='0 4000':g='0 0':t=64:r=8000:n=7:h=linear",
      "-c:a", "copy", "-frames:a", "5", "-f", "f32le", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const expected = new Uint8Array(35 * 4);
  new DataView(expected.buffer).setFloat32(32 * 4, 1, true);
  assert.deepEqual(await readFuseFile(fs, "/out"), expected);
});
