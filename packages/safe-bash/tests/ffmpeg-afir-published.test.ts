import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const args = ["-v", "error", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
  "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/ir", "-filter_complex",
  "[0:a]asetnsamples=n=32:p=0[a];[1:a]asetnsamples=n=32:p=0[b];" +
  "[a][b]afir=dry=1:wet=1:gtype=none:irnorm=-1:irgain=1:minp=8:maxp=8:precision=double[out]",
  "-map", "[out]", "-f", "s16le", "/out"];

// These causal convolution models match the recorded FFmpeg 7.0.2 PCM16
// results. Explicit irnorm=-1 disables normalization; gtype=none alone does not.
for (const frames of [65, 257, 1025]) {
  test(`bundled afir convolves ${frames} stereo frames through EOF`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.alloc(frames * 16);
    const impulse = Buffer.alloc(3 * 16);
    const expected = Buffer.alloc(frames * 4);
    const taps = [0.5, 0.25, 0.125];
    for (let channel = 0; channel < 2; channel++) {
      const sample = (i: number) => i < 0 ? 0 : channel === 0 ? (i % 7 - 3) / 16 : (i % 11 - 5) / 32;
      taps.forEach((tap, i) => impulse.writeDoubleLE(tap, i * 16 + channel * 8));
      for (let i = 0; i < frames; i++) {
        input.writeDoubleLE(sample(i), i * 16 + channel * 8);
        const filtered = taps.reduce((sum, tap, k) => sum + tap * sample(i - k), 0);
        expected.writeInt16LE(filtered * 32768, i * 4 + channel * 2);
      }
    }
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/ir", impulse);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args,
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
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/ir")), impulse);
    assert.ok(peak > 0);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}

test("bundled afir enforces output bytes through the final partial frame", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Buffer.alloc(65 * 16));
  await writeFuseFile(fs, "/ir", Buffer.alloc(3 * 16));
  let written = 0, reserved = 0, stderr = "";
  const result = await createFfmpegCommand({ limits: { maxOutputBytes: 259 } }).execute({
    command: "ffmpeg", args: [...args.slice(0, -1), "pipe:1"], fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write(bytes) { written += bytes.length; } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("limit exceeded"), stderr);
  assert.ok(written > 0 && written <= 259);
  assert.equal(reserved, 0);
});

test("bundled afir refuses memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("afir memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, values) { allocations++; return Reflect.construct(target, values); }
  }));
  await assert.rejects(async () => createFfmpegCommand().execute({
    command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes > 0); throw reason; } }
  }), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled afir stops active convolution on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.alloc(65 * 16);
    const impulse = Buffer.alloc(3 * 16);
    input.writeDoubleLE(0.25);
    impulse.writeDoubleLE(0.5);
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/ir", impulse);
    const controller = new AbortController(), reason = new Error(`stop afir: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(async () => createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", ...args.slice(0, -1), "pipe:1"], fs, cwd: "/", env: {},
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stderr: { async write() {} },
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    }), error => error === reason);
    assert.ok(writes > 0);
    assert.equal(reserved, 0);
  });
}
