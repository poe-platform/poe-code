import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import automaticTaps from "./fixtures/ffmpeg-sinc-round.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 PCM16 responses: rounding changes automatically selected taps.
for (const { args, hex } of automaticTaps) {
  test(`bundled sinc matches automatic tap selection for ${args[6]}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "", checks = 0, reserved = 0, peak = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write() { assert.fail("unexpected stdout for file output"); } },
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
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(hex, "hex"));
    assert.ok(checks > 1);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}

// Native FFmpeg 7.0.2 and an independent float32 sinc model agree byte-for-byte.
for (const [taps, count, hash] of [
  [65, 128, "10448c9f8abff4319641730ec1d15ecbf57fff62f94f11bcc7bffb22671423b1"],
  [257, 512, "86155964dd55ae852a2417fa1713172186e6badf931b5025446be9b1b3a8a1ea"],
  [1025, 2048, "52521a07385ca23b8d52b7ab09f5342ba1dc479f385d5393cf4072917bcccea0"]
] as const) {
  test(`bundled sinc emits ${taps} FIR taps and stops after ${count} padded samples`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "", reserved = 0, peak = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i",
        `sinc=sample_rate=8000:lp=2000:lptaps=${taps}:beta=0:phase=50:n=32`, "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write() { assert.fail("unexpected stdout for file output"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, count * 2);
    assert.equal(createHash("sha256").update(output).digest("hex"), hash);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}

for (const [options, count, frameSize] of [
  [["-frames:a", "1"], 32, 32], [["-frames:a", "3"], 96, 32],
  [["-t", "0.005"], 40, 32], [["-t", "1"], 128, 32], [["-frames:a", "3"], 128, 50]
] as const) {
  test(`bundled sinc honors ${options.join(" ")} with ${frameSize}-sample frames and a nonzero Kaiser window`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const chunks: Buffer[] = [];
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i",
        `sinc=r=8000:lp=1200:lptaps=65:beta=5:nb_samples=${frameSize}`, ...options, "-f", "s16le", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { chunks.push(Buffer.from(bytes)); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = Buffer.concat(chunks);
    assert.equal(output.length, count * 2);
    assert.ok(output.some(byte => byte !== 0));
    // Recorded native leading taps, including float-to-PCM rounding.
    assert.deepEqual(Array.from({ length: 8 }, (_, i) => output.readInt16LE(i * 2)), [-11, -14, 0, 26, 40, 17, -39, -83]);
  });
}

test("bundled sinc enforces the output budget and releases its runtime reservation", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let written = 0, reserved = 0, stderr = "";
  const result = await createFfmpegCommand({ limits: { maxOutputBytes: 255 } }).execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i",
      "sinc=r=8000:lp=2000:lptaps=65:beta=0:n=32", "-f", "s16le", "pipe:1"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { written += bytes.length; } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("limit exceeded"), stderr);
  assert.ok(written <= 255);
  assert.equal(reserved, 0);
});
