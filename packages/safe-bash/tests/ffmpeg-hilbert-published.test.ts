import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-hilbert.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 output, also matched by FFmpeg WASM 5.
for (const { taps, hex } of reference) {
  test(`bundled hilbert emits exactly ${taps} mono coefficients through EOF`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i",
        `hilbert=sample_rate=8000:taps=${taps}:n=32:w=rect`, "-f", "s16le", "/out"],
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
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), hex);
    assert.ok(peak > 0);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}

for (const [source, args, start, count] of [
  ["hilbert=r=8000:t=65:nb_samples=7:win_func=0", ["-ss", "0.001", "-t", "1"], 8, 57],
  ["hilbert=8000:65:7:rect", ["-frames:a", "2"], 0, 14],
  ["hilbert=r=8000:t=65:w=rect", ["-t", "0.004"], 0, 32]
] as const) {
  test(`bundled hilbert honors aliases, frame size and output bounds: ${source}`, async t => {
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
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), reference[0]!.hex.slice(start * 4, (start + count) * 4));
  });
}

test("bundled hilbert retains float mono frames, timestamps and the short final frame", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "info", "-f", "lavfi", "-i", "hilbert=r=8000:t=65:n=32:w=rect",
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

for (const window of ["blackman", "hann"]) {
  test(`bundled hilbert applies the ${window} window to nonzero coefficients`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i",
        `hilbert=r=8000:t=65${window === "blackman" ? "" : ":w=hann"}`, "-f", "f32le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 65 * 4);
    for (let i = 0; i < 65; i++) {
      const angle = 2 * Math.PI * i / 64;
      const weight = window === "blackman"
        ? 0.42659 - 0.49656 * Math.cos(angle) + 0.076849 * Math.cos(2 * angle)
        : (1 - Math.cos(angle)) / 2;
      const expected = i % 2 === 0 ? 0 : weight * 2 / (Math.PI * (i - 32));
      assert.ok(Math.abs(output.readFloatLE(i * 4) - expected) < 1e-7, `coefficient ${i}`);
    }
  });
}

test("bundled hilbert rejects an even tap count", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", "hilbert=taps=12", "-f", "s16le", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("must be odd"), stderr);
});

test("bundled hilbert enforces output bytes across its final partial frame", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let written = 0, stderr = "";
  const result = await createFfmpegCommand({ limits: { maxOutputBytes: 129 } }).execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", "hilbert=r=8000:t=65:n=32:w=rect", "-f", "s16le", "pipe:1"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write(bytes) { written += bytes.length; } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("limit exceeded"), stderr);
  assert.equal(written, 128);
});

test("bundled hilbert refuses memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("hilbert memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(async () => createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", "hilbert=t=65", "-f", "s16le", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes > 0); throw reason; } }
  }), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled hilbert stops on ${stop} and releases reserved memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const controller = new AbortController(), reason = new Error(`hilbert ${stop}`);
    let reserved = 0, written = 0;
    await assert.rejects(async () => createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", "hilbert=t=65535:n=32:w=rect", "-f", "s16le", "pipe:1"],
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
