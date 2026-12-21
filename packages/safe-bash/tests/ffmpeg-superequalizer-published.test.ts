import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const length of [65, 257, 1025]) {
  test(`bundled superequalizer silences ${length} stereo samples with zero band gains`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.alloc(length * 16);
    for (let i = 0; i < length; i++) {
      input.writeDoubleLE((i % 7 - 3) / 16, i * 16);
      input.writeDoubleLE((i % 11 - 5) / 32, i * 16 + 8);
    }
    await writeFuseFile(fs, "/in", input);
    const gains = Array.from({ length: 18 }, (_, i) => `${i + 1}b=0`).join(":");
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "f64le", "-ar", "48000", "-ac", "2", "-i", "/in",
        "-af", `asetnsamples=n=32:p=0,superequalizer=${gains}`, "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.alloc(length * 4));
  });
}

test("bundled superequalizer retains independent channel history across FIR blocks", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const length = 17000;
  const input = Buffer.alloc(length * 8);
  const expected = Buffer.alloc(length * 4);
  for (let i = 0; i < length; i++) {
    input.writeFloatLE((i % 7 - 3) / 16, i * 8);
    input.writeFloatLE((i % 11 - 5) / 32, i * 8 + 4);
    // Unity gains produce a delayed impulse: 8,191 FIR taps, center at sample 4,095.
    if (i >= 4095) {
      expected.writeInt16LE(((i - 4095) % 7 - 3) * 2048, i * 4);
      expected.writeInt16LE(((i - 4095) % 11 - 5) * 1024, i * 4 + 2);
    }
  }
  await writeFuseFile(fs, "/in", input);
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "f32le", "-ar", "48000", "-ac", "2", "-i", "/in",
      "-filter_complex", "[0:a]asetnsamples=n=32:p=0,superequalizer[out]", "-map", "[out]", "-f", "s16le", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const output = Buffer.from(await readFuseFile(fs, "/out"));
  assert.equal(output.length, expected.length);
  assert.equal(Buffer.compare(output, expected), 0);
});

test("bundled superequalizer applies a nonuniform band gain to stereo impulses", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = Buffer.alloc(4200 * 8);
  input.writeFloatLE(1, 0);
  input.writeFloatLE(-0.5, 4);
  await writeFuseFile(fs, "/in", input);
  const gains = Array.from({ length: 18 }, (_, i) => `${i + 1}b=${i === 8 ? 2 : 0}`).join(":");
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "f32le", "-ar", "48000", "-ac", "2", "-i", "/in",
      "-af", `superequalizer=${gains}`, "-f", "f32le", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const output = Buffer.from(await readFuseFile(fs, "/out"));
  assert.equal(output.length, input.length);
  // Independent ideal bandpass: center tap = gain * bandwidth / Nyquist.
  const center = 2 * (1046.5023 - 739.9884) / 24000;
  assert.ok(Math.abs(output.readFloatLE(4095 * 8) - center) < 1e-7);
  assert.ok(Math.abs(output.readFloatLE(4095 * 8 + 4) + center / 2) < 1e-7);
  // The Kaiser window is effectively unity near the center; check the oscillating response too.
  for (const offset of [-13, -7, -1, 1, 7, 13]) {
    const sinc = (frequency: number) => Math.sin(2 * Math.PI * frequency * offset / 48000) / (Math.PI * offset);
    const expected = 2 * (sinc(1046.5023) - sinc(739.9884));
    assert.ok(Math.abs(output.readFloatLE((4095 + offset) * 8) - expected) < 2e-6);
    assert.ok(Math.abs(output.readFloatLE((4095 + offset) * 8 + 4) + expected / 2) < 1e-6);
  }
});
