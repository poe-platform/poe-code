import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const taps of [65, 257, 1025]) {
  test(`bundled afirsrc emits exactly ${taps} zero coefficients through EOF`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i",
        `afirsrc=sample_rate=8000:taps=${taps}:n=32:f='0 1':m='0 0':p='0 0':w=rect`, "-f", "s16le", "/out"],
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
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.alloc(taps * 2));
    assert.ok(peak > 0);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}

for (const [source, args, start, count] of [
  ["afirsrc=taps=65:frequency='0 1':magnitude='0.5 0.5':phase='0 0':sample_rate=8000:nb_samples=7:win_func=rect", [], 0, 65],
  ["afirsrc@fir=65:0 1:0.5 0.5:0 0:8000:7:rect", ["-frames:a", "2"], 0, 14],
  ["afirsrc=t=64:f='0 1':m='0.5 0.5':p='0 0':r=8000:n=7:w=0", ["-ss", "0.001", "-t", "1"], 8, 57],
  ["afirsrc=t=65:r=8000:m='0.5 0.5':w=rect", ["-t", "0.004"], 0, 32]
] as const) {
  test(`bundled afirsrc honors options, frame limits and finite duration: ${source}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", source, ...args, "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, count * 2);
    // Flat half-amplitude spectrum, 128-point inverse FFT: center 0.5,
    // odd offsets 1/128, and zero at every other noncentral coefficient.
    for (let i = 0; i < count; i++) {
      const offset = start + i - 32;
      assert.equal(output.readInt16LE(i * 2), offset === 0 ? 16384 : offset % 2 !== 0 ? 256 : 0);
    }
  });
}

for (const window of ["rect", "hann", "blackman"]) {
  test(`bundled afirsrc interpolates nonzero magnitude and phase with ${window}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i",
        `afirsrc=t=17:r=8000:n=7:f='0 0.25 1':m='0.2 0.75 0.1':p='0 0.5 -0.25'${window === "blackman" ? "" : `:w=${window}`}`,
        "-f", "f32le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 17 * 4);
    // Independent direct inverse DFT, with the source's half-spectrum and
    // symmetric placement. No FFT or native subprocess runs in this test.
    for (let i = 0; i < 17; i++) {
      let coefficient = 0;
      for (let bin = 0; bin < 16; bin++) {
        const frequency = bin / 16;
        const fraction = frequency <= 0.25 ? frequency / 0.25 : (frequency - 0.25) / 0.75;
        const magnitude = frequency <= 0.25 ? 0.2 + fraction * 0.55 : 0.75 - fraction * 0.65;
        const phase = frequency <= 0.25 ? fraction * 0.5 : 0.5 - fraction * 0.75;
        coefficient += magnitude * Math.cos(phase + 2 * Math.PI * bin * Math.abs(i - 8) / 32) / 16;
      }
      const angle = 2 * Math.PI * i / 16;
      const weight = window === "rect" ? 1 : window === "hann" ? (1 - Math.cos(angle)) / 2
        : 0.42659 - 0.49656 * Math.cos(angle) + 0.076849 * Math.cos(2 * angle);
      assert.ok(Math.abs(output.readFloatLE(i * 4) - coefficient * weight) < 2e-7, `coefficient ${i}`);
    }
  });
}

test("bundled afirsrc retains float mono frames, timestamps and the short final frame", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "info", "-f", "lavfi", "-i", "afirsrc=r=8000:t=65:n=32:w=rect",
      "-af", "ashowinfo", "-f", "null", "-"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const frames = stderr.split("\n").filter(line => line.includes("Parsed_ashowinfo"));
  assert.equal(frames.length, 3);
  for (const [index, pts, count] of [[0, 0, 32], [1, 32, 32], [2, 64, 1]]) {
    assert.ok(frames[index!]!.includes(`n:${index} pts:${pts} `), stderr);
    assert.ok(frames[index!]!.includes(`fmt:flt channels:1 chlayout:mono rate:8000 nb_samples:${count} `), stderr);
  }
});

test("bundled afirsrc enforces output bytes across its final partial frame", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let written = 0, stderr = "";
  const result = await createFfmpegCommand({ limits: { maxOutputBytes: 129 } }).execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", "afirsrc=r=8000:t=65:n=32:w=rect", "-f", "s16le", "pipe:1"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write(bytes) { written += bytes.length; } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("limit exceeded"), stderr);
  assert.equal(written, 128);
});

test("bundled afirsrc refuses memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("afirsrc memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(async () => createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", "afirsrc=t=65", "-f", "s16le", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes > 0); throw reason; } }
  }), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled afirsrc stops on ${stop} and releases reserved memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const controller = new AbortController(), reason = new Error(`afirsrc ${stop}`);
    let reserved = 0, written = 0;
    await assert.rejects(async () => createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", "afirsrc=t=65535:n=32:w=rect", "-f", "s16le", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stderr: { async write() {} },
      stdout: { async write(bytes) {
        assert.ok(reserved > 0);
        written += bytes.length;
        if (stop === "cancel") controller.abort(reason);
      } },
      checkBudget() { if (stop === "budget" && written > 0) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    }), error => error === reason);
    assert.ok(written > 0);
    assert.equal(reserved, 0);
  });
}
