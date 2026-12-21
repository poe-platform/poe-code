import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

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
  await assert.rejects(createFfmpegCommand().execute({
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
