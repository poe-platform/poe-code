import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Native Rubber Band 3.3 single-file build, matching the shipped runtime:
// stereo PCM16 / 16000 Hz, realtime, tempo=1.1, pitch=1.25; process the
// requested 1280-frame blocks, mark the last block final, retrieve available
// samples and round to PCM16. The earlier FFmpeg 7 static build used a different
// Rubber Band implementation; its realtime timing/samples are not compatible.
const recording: {
  inputHex: string;
  cases: { frames: number; preserved: boolean; outputFrames: number; sha256: string }[];
} = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-rubberband-formant.json.gz", import.meta.url))).toString());

const input = Buffer.from(recording.inputHex, "hex");
const args = ["-v", "error", "-y", "-f", "s16le", "-ar", "16000", "-ac", "2", "-i", "/in"];
const filter = "rubberband=tempo=1.1:pitch=1.25";

function power(samples: Buffer, channel: number, frequency: number): number {
  const start = Math.floor(samples.length / 16), end = Math.floor(samples.length * 3 / 16);
  let real = 0, imaginary = 0;
  for (let frame = start; frame < end; frame++) {
    const value = samples.readInt16LE(frame * 4 + channel * 2);
    const phase = 2 * Math.PI * frequency * (frame - start) / 16000;
    real += value * Math.cos(phase);
    imaginary += value * Math.sin(phase);
  }
  return real * real + imaginary * imaginary;
}

for (const frames of [6144, 9216, 13312]) {
  test(`bundled rubberband preserves formants at ${frames} input frames`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input.subarray(0, frames * 4));
    const outputs: Buffer[] = [];
    for (const reference of recording.cases.filter(item => item.frames === frames)) {
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: [...args, "-af", filter + (reference.preserved ? ":formant=preserved" : ""),
          "-t", "0.9", "-frames:a", "64", "-bitexact", "-c:a", "pcm_s16le", "-f", "s16le", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) {
          reserved += bytes; peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, reference.outputFrames * 4);
      assert.equal(createHash("sha256").update(output).digest("hex"), reference.sha256);
      assert.ok(checks > 1);
      assert.ok(peak > 0);
      assert.equal(reserved, 0);
      for (const [channel, original, shifted] of [[0, 400, 500], [1, 640, 800]] as const) {
        let frequency: number = shifted, strongest = 0;
        for (let candidate = shifted - 20; candidate <= shifted + 20; candidate++) {
          const energy = power(output, channel, candidate);
          if (energy > strongest) { strongest = energy; frequency = candidate; }
        }
        assert.ok(Math.abs(frequency - shifted) <= 6, `channel ${channel} peak ${frequency} Hz`);
        assert.ok(strongest > 100 * power(output, channel, original), `channel ${channel} pitch shifted`);
      }
      outputs.push(output);
    }
    assert.equal(outputs.length, 2);
    assert.equal(outputs[0]!.length, outputs[1]!.length, "formant mode preserves output length");
    assert.notDeepEqual(outputs[0], outputs[1], "formant mode changes the recorded spectral envelope");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input.subarray(0, frames * 4));
  });
}

for (const exact of [false, true]) {
  test(`bundled preserved formants enforce the ${exact ? "exact" : "undersized"} output budget`, async t => {
    const reference = recording.cases[0]!;
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input.subarray(0, reference.frames * 4));
    let stderr = "", reserved = 0;
    const result = await createFfmpegCommand({ limits: { maxFileBytes: reference.outputFrames * 4 - (exact ? 0 : 1) } }).execute({
      command: "ffmpeg", args: [...args, "-af", filter + ":formant=preserved", "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    if (exact) {
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(createHash("sha256").update(await readFuseFile(fs, "/out")).digest("hex"), reference.sha256);
    } else {
      assert.notEqual(result.exitCode, 0);
      assert.ok(stderr.includes("file write limit exceeded"), stderr);
    }
    assert.equal(reserved, 0);
  });
}

for (const stop of ["cancel", "budget"]) {
  test(`bundled preserved formants stop active processing on ${stop}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    const controller = new AbortController(), reason = new Error(`stop formants: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: [...args, "-af", filter + ":formant=preserved", "-f", "s16le", "pipe:1"],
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
}

test("bundled preserved formants reserve memory before allocation", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input);
  const reason = new Error("formant memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, arguments_) { allocations++; return Reflect.construct(target, arguments_); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: [...args, "-af", filter + ":formant=preserved", "-f", "s16le", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes > 0); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
  await assert.rejects(readFuseFile(fs, "/out"));
});
