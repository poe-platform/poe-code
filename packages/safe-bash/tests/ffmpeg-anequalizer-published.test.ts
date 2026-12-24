import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded PCM16 output agrees byte-for-byte in FFmpeg 7.0.2 and WASM 5.1.4.
for (const [frames, hash] of [
  [128, "52d3bb2a11ca96d98f203e11ce66dfd0e1381650850fdcdbab6d1335a5c6c676"],
  [512, "33b13cc961981e43b4f5c5a44178241c2b666c0abbda155ef005f84395a9097b"],
  [1024, "447fdb6b89dfdb8813daa09898b86f0e45e4d5b0abded65f010229dd94030d77"]
] as const) {
  test(`bundled anequalizer applies a 6 dB band only to the selected channel over ${frames} frames`, async t => {
    const input = Buffer.alloc(frames * 16);
    for (let i = 0; i < frames; i++) {
      input.writeDoubleLE(Math.sin(2 * Math.PI * 1000 * i / 8000) / 16, i * 16);
      input.writeDoubleLE((i % 7 - 3) / 32, i * 16 + 8);
    }
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    let reserved = 0;
    let peak = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
        "-af", "anequalizer=params='c0 f=1000 w=200 g=6 t=0'", "-c:a", "pcm_s16le", "-f", "s16le", "/out"],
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
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, frames * 4);
    assert.equal(createHash("sha256").update(output).digest("hex"), hash);
    for (let i = 0; i < frames; i++) {
      assert.equal(output.readInt16LE(i * 4 + 2), (i % 7 - 3) * 1024);
    }
    if (frames === 1024) {
      let inputPower = 0;
      let outputPower = 0;
      for (let i = frames - 256; i < frames; i++) {
        inputPower += input.readDoubleLE(i * 16) ** 2;
        outputPower += (output.readInt16LE(i * 4) / 32768) ** 2;
      }
      const decibels = 10 * Math.log10(outputPower / inputPower);
      // This tolerance includes settling and PCM16 quantization for this fixture.
      assert.ok(Math.abs(decibels - 6) < 0.002, `${decibels} dB`);
    }
    assert.deepEqual(await readFuseFile(fs, "/in"), new Uint8Array(input));
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}

for (const frames of [65, 257, 1025]) {
  test(`bundled anequalizer preserves ${frames} stereo samples at zero gain`, async t => {
    const input = Buffer.alloc(frames * 16);
    const expected = Buffer.alloc(frames * 4);
    for (let i = 0; i < frames; i++) {
      input.writeDoubleLE((i % 7 - 3) / 16, i * 16);
      input.writeDoubleLE((i % 11 - 5) / 32, i * 16 + 8);
      expected.writeInt16LE((i % 7 - 3) * 2048, i * 4);
      expected.writeInt16LE((i % 11 - 5) * 1024, i * 4 + 2);
    }
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    let reserved = 0;
    let peak = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
        "-af", "asetnsamples=n=32:p=0,anequalizer=params='c0 f=1000 w=200 g=0 t=0|c1 f=2000 w=400 g=0 t=0'",
        "-f", "s16le", "/out"],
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
    assert.deepEqual(await readFuseFile(fs, "/out"), new Uint8Array(expected));
    assert.deepEqual(await readFuseFile(fs, "/in"), new Uint8Array(input));
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}

test("bundled anequalizer boosts and cuts separate stereo bands across audio frames", async t => {
  const frames = 2048;
  const input = Buffer.alloc(frames * 16);
  for (let i = 0; i < frames; i++) {
    input.writeDoubleLE(Math.sin(2 * Math.PI * 1000 * i / 8000) / 16, i * 16);
    input.writeDoubleLE(Math.sin(2 * Math.PI * 2000 * i / 8000) / 16, i * 16 + 8);
  }
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input);
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
      "-af", "asetnsamples=n=32:p=0,anequalizer=params='c0 f=1000 w=200 g=6 t=0|c1 f=2000 w=400 g=-6 t=0'",
      "-f", "f64le", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const output = Buffer.from(await readFuseFile(fs, "/out"));
  assert.equal(output.length, input.length);
  // Once the transient settles, a tone at the band center has the selected gain.
  for (let channel = 0; channel < 2; channel++) {
    let inputPower = 0;
    let outputPower = 0;
    for (let i = 1024; i < frames; i++) {
      inputPower += input.readDoubleLE(i * 16 + channel * 8) ** 2;
      outputPower += output.readDoubleLE(i * 16 + channel * 8) ** 2;
    }
    const decibels = 10 * Math.log10(outputPower / inputPower);
    assert.ok(Math.abs(decibels - (channel === 0 ? 6 : -6)) < 0.01, `channel ${channel}: ${decibels} dB`);
  }
});

test("bundled anequalizer preserves output when its memory reservation is denied", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const existing = new Uint8Array([1, 2, 3]);
  await writeFuseFile(fs, "/in", new Uint8Array(65 * 16));
  await writeFuseFile(fs, "/out", existing);
  const reason = new Error("memory budget exhausted");
  await assert.rejects(async () => createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-y", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
      "-af", "anequalizer=params='c0 f=1000 w=200 g=6 t=0'", "-f", "s16le", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
    memoryBudget: { reserve(bytes) {
      assert.ok(bytes >= 512 * 1024 * 1024);
      throw reason;
    } }
  }), error => error === reason);
  assert.deepEqual(await readFuseFile(fs, "/out"), existing);
});
