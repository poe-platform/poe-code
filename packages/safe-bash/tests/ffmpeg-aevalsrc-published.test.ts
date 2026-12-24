import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import expressions from "./fixtures/ffmpeg-aevalsrc-expressions.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 PCM16: 256 mono samples at 8000 Hz.
for (const { source, hex } of expressions) {
  for (const frameOptions of ["", ":n=37"]) {
    test(`bundled aevalsrc evaluates sample-index expressions: ${source}${frameOptions}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-f", "lavfi", "-i", source + frameOptions,
          "-f", "s16le", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(hex, "hex"));
    });
  }
}

for (const count of [65, 257, 1025]) {
  test(`bundled aevalsrc emits exactly ${count} nonzero stereo sample pairs`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    let reserved = 0;
    let peak = 0;
    try {
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-f", "lavfi", "-i",
          `aevalsrc=exprs='0.125|-0.25':sample_rate=8000:d=${count / 8000}:n=32`, "-f", "s16le", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) {
          reserved += bytes;
          peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const expected = Buffer.alloc(count * 4);
      for (let i = 0; i < count; i++) {
        expected.writeInt16LE(4096, i * 4);
        expected.writeInt16LE(-8192, i * 4 + 2);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
      assert.ok(peak > 0);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}

for (const [source, args, expected] of [
  ["aevalsrc=0.125:nb_samples=3:s=8000:duration=0.001:c=mono", ["-frames:a", "2"], Array(6).fill(4096)],
  ["aevalsrc=n/32768|t*s/32768:s=8000:d=0.001:n=3", ["-t", "0.002"],
    Array.from({ length: 8 }, (_, i) => [i, i]).flat()],
  ["aevalsrc=0:s=8000", ["-t", "0.001"], Array(8).fill(0)]
] as const) {
  test(`bundled aevalsrc honors source options and output bounds: ${source}`, async t => {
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
    assert.deepEqual(Array.from({ length: output.length / 2 }, (_, i) => output.readInt16LE(i * 2)), expected);
  });
}

test("bundled aevalsrc rejects memory before allocating the worker", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("aevalsrc memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(async () => createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", "aevalsrc=0.125:s=8000:d=0.001", "-f", "s16le", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() { assert.fail("diagnostic after memory rejection"); } },
    memoryBudget: { reserve(bytes) { assert.ok(bytes > 0); throw reason; } }
  }), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled aevalsrc stops ongoing generation on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const controller = new AbortController(), reason = new Error(`aevalsrc ${stop}`);
    let reserved = 0, written = 0;
    await assert.rejects(async () => createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", "aevalsrc=0.125|-0.25:s=8000:n=32",
        "-f", "s16le", "pipe:1"],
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

test("bundled aevalsrc charges generated PCM bytes across frames", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let written = 0, stderr = "";
  const result = await createFfmpegCommand({ limits: { maxOutputBytes: 259 } }).execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i",
      "aevalsrc=0.125|-0.25:s=8000:d=0.008125:n=32", "-f", "s16le", "pipe:1"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { written += bytes.length; } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("limit exceeded"), stderr);
  assert.equal(written, 256, "reject the final stereo sample before writing beyond the limit");
});
