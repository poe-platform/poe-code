import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/rubberband-phase.json" with { type: "json" };

// Recorded stereo PCM16 inputs at 16 kHz: 400 Hz left and 640 Hz right.
// Rubber Band's FFT/resampler builds differ in samples and EOF buffering, so
// compare the phase modes and independently measure the requested pitch shift.
const input = inflateSync(Buffer.from(fixture.inputDeflate, "base64"));
const filter = "rubberband=tempo=1.1:pitch=1.25";

for (const frames of fixture.frames) test(`bundled rubberband independently phases ${frames} stereo frames`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const source = input.subarray(0, frames * 4);
  await writeFuseFile(fs, "/in", source);
  const outputs: Buffer[] = [];
  for (const phase of ["", ":phase=laminar", ":phase=independent"]) {
    let stderr = "", reserved = 0, admissions = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-y", "-f", "s16le", "-ar", "16000", "-ac", "2", "-i", "/in",
        "-af", filter + phase, "-t", "0.9", "-frames:a", "64", "-bitexact", "-c:a", "pcm_s16le", "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        assert.ok(bytes > 0);
        admissions++;
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.ok(admissions > 0);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
    outputs.push(Buffer.from(await readFuseFile(fs, "/out")));
  }
  const [control, laminar, independent] = outputs;
  assert.ok(control && laminar && independent);
  assert.deepEqual(laminar, control, "laminar is the default phase mode");
  assert.equal(independent.length, control.length, "phase mode preserves output length");
  assert.ok(Math.abs(independent.length / 4 - frames / 1.1) <= 1, "tempo scales frame count");
  assert.notDeepEqual(independent, control, "independent phase must change the samples");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), source);
  for (const output of [control, independent]) {
    for (const [channel, original, shifted] of [[0, 400, 500], [1, 640, 800]] as const) {
      let peak: number = shifted, power = 0;
      for (let frequency = shifted - 10; frequency <= shifted + 10; frequency++) {
        const candidate = tonePower(output, channel, frequency);
        if (candidate > power) { power = candidate; peak = frequency; }
      }
      assert.ok(Math.abs(peak - shifted) <= 6, `channel ${channel}: peak ${peak} Hz`);
      assert.ok(power > 100 * tonePower(output, channel, original), `channel ${channel}: shifted tone dominates`);
    }
  }
});

function tonePower(output: Buffer, channel: number, frequency: number) {
  const frames = output.length / 4;
  let real = 0, imaginary = 0;
  for (let i = Math.floor(frames / 4); i < Math.floor(frames * 3 / 4); i++) {
    const sample = output.readInt16LE(i * 4 + channel * 2);
    const phase = 2 * Math.PI * frequency * i / 16000;
    real += sample * Math.cos(phase);
    imaginary += sample * Math.sin(phase);
  }
  return real * real + imaginary * imaginary;
}

for (const stop of ["cancel", "budget"]) test(`bundled independent rubberband stops on ${stop} and releases memory`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input.subarray(0, fixture.frames[0]! * 4));
  const controller = new AbortController();
  const reason = new Error(`stop independent phase: ${stop}`);
  let reserved = 0, writes = 0;
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-stream_loop", "-1", "-f", "s16le", "-ar", "16000", "-ac", "2", "-i", "/in",
      "-af", filter + ":phase=independent", "-f", "s16le", "pipe:1"],
    fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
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
  assert.equal(writes, 1);
  assert.equal(reserved, 0);
});
