import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Native FFmpeg 8.0.1 with Rubber Band 3.3's single-file build (built-in
// FFT/resampler), recorded twice: stereo PCM16 at 16 kHz, tempo=1.1, pitch=1.25.
// Unlike older FFmpeg 7 recordings, both modes drain to 12102 frames.
// Native/Wasm floating-point differences allow at most 3 PCM16 units per
// sample and 0.25 RMS units; duration and channel pitch are checked independently.
const recordings: {
  case: { name: string; frames: number; inputHex: string; args: string[] };
  reference: { hex: string };
}[] = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-rubberband-smoothing.json.gz", import.meta.url))).toString());

for (const { case: input, reference } of recordings) {
  test(`bundled ${input.name} retains shifted stereo tones and drains the waveform`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(input.inputHex, "hex"));
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: input.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const actual = Buffer.from(await readFuseFile(fs, "/out"));
    const expected = Buffer.from(reference.hex, "hex");
    assert.equal(actual.length, Math.round(input.frames / 1.1) * 4);
    assert.equal(actual.length, expected.length);
    let squaredError = 0;
    for (let offset = 0; offset < actual.length; offset += 2) {
      const error = actual.readInt16LE(offset) - expected.readInt16LE(offset);
      assert.ok(Math.abs(error) <= 3, `sample ${offset / 2}: difference ${error}`);
      squaredError += error * error;
    }
    assert.ok(Math.sqrt(squaredError / (actual.length / 2)) <= 0.25);
    for (const [channel, shifted] of [[0, 500], [1, 800]] as const) {
      const power = (frequency: number) => {
        let real = 0, imaginary = 0;
        for (let frame = 0; frame < actual.length / 4; frame++) {
          const sample = actual.readInt16LE(frame * 4 + channel * 2);
          const angle = 2 * Math.PI * frequency * frame / 16000;
          real += sample * Math.cos(angle);
          imaginary += sample * Math.sin(angle);
        }
        return real * real + imaginary * imaginary;
      };
      let peakFrequency = 0, peakPower = 0;
      for (let frequency = shifted - 20; frequency <= shifted + 20; frequency++) {
        const candidate = power(frequency);
        if (candidate > peakPower) { peakPower = candidate; peakFrequency = frequency; }
      }
      assert.ok(Math.abs(peakFrequency - shifted) <= 6, `channel ${channel}: ${peakFrequency} Hz`);
      assert.ok(peakPower > 100 * power(shifted / 1.25), `channel ${channel}: shifted tone dominates`);
    }
    assert.equal(Buffer.from(await readFuseFile(fs, "/in")).toString("hex"), input.inputHex);
    assert.ok(peak > 0);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}

for (const exact of [false, true]) {
  test(`bundled smoothed rubberband bounds output at ${exact ? "exactly" : "one byte below"} its PCM size`, async t => {
    const { case: input, reference } = recordings[0]!;
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(input.inputHex, "hex"));
    let stderr = "", reserved = 0;
    const result = await createFfmpegCommand({ limits: { maxFileBytes: reference.hex.length / 2 - (exact ? 0 : 1) } }).execute({
      command: "ffmpeg", args: input.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    if (exact) {
      assert.equal(result.exitCode, 0, stderr);
      assert.equal((await readFuseFile(fs, "/out")).length, reference.hex.length / 2);
    } else {
      assert.notEqual(result.exitCode, 0);
      assert.ok(stderr.includes("file write limit exceeded"), stderr);
    }
    assert.equal(reserved, 0);
  });
}

test("bundled smoothed rubberband reserves memory before allocating working buffers", async t => {
  const { case: input } = recordings[0]!;
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Buffer.from(input.inputHex, "hex"));
  const reason = new Error("rubberband memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: input.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes > 0); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
  await assert.rejects(readFuseFile(fs, "/out"));
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled smoothed rubberband releases memory and preserves active ${stop}`, async t => {
    const { case: input } = recordings[0]!;
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(input.inputHex, "hex"));
    const controller = new AbortController();
    const reason = new Error(`stop smoothed rubberband: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: [...input.args.slice(0, -1), "pipe:1"], fs, cwd: "/", env: {},
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      stderr: { async write() {} },
      checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.ok(writes > 0);
    assert.equal(reserved, 0);
  });
}
