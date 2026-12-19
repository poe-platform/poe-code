import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../src/audio-ast.js";

async function run(inputs: number[][][], bits: 16 | 32, args: string[]) {
  const fs = createMemoryFuseFileSystem();
  const errors: Uint8Array[] = [];
  const stdout: Uint8Array[] = [];
  const files = inputs.map(channels => encodeWav({
    sampleRate: 8000,
    channels: channels.map(samples => Float64Array.from(samples, sample => sample / 2 ** (bits - 1)))
  }, { bitsPerSample: bits }));
  try {
    for (const [index, bytes] of files.entries()) await writeFuseFile(fs, `/in${index}.wav`, bytes);
    const result = await createSoxCommand().execute({
      command: "sox", args: [...args, "-b", "32", "-e", "signed-integer", "/out.wav"],
      cwd: "/", env: {}, fs, signal: AbortSignal.timeout(5000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { errors.push(bytes.slice()); } }
    });
    for (const [index, bytes] of files.entries()) assert.deepEqual(await readFuseFile(fs, `/in${index}.wav`), bytes);
    const stderr = Buffer.concat(errors).toString();
    if (result.exitCode !== 0) {
      await assert.rejects(readFuseFile(fs, "/out.wav"), { code: "ENOENT" });
      return { ...result, stderr, channels: [] };
    }
    assert.equal(Buffer.concat(stdout).length, 0);
    const pcm = decodePcm(await readFuseFile(fs, "/out.wav"));
    assert.equal(pcm.sampleRate, 8000);
    return { ...result, stderr, channels: pcm.channels.map(channel => Array.from(channel, sample => sample * 2 ** 31)) };
  } finally {
    await fs.destroy();
  }
}

// SoX 14.4.2 sox.c:balance_input applies SOX_ROUND_CLIP_COUNT before combining.
// PCM32 output avoids automatic dither, retaining exact integer expectations.
test("bundled SoX applies file-specific volume with both spellings and stereo input", async () => {
  const samples = [-8192, -4096, 0, 4096, 8192, 0];
  for (const [option, factor, channels] of [
    ["-v", 0, 1], ["--volume", .5, 2], ["-v", 1, 2],
    ["--volume", 2, 1], ["-v", -1, 2], ["--volume", -.5, 1]
  ] as const) {
    const input = Array.from({ length: channels }, (_, channel) => channel ? samples.toReversed() : samples);
    const result = await run([input], 16, [option, String(factor), "/in0.wav"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.channels, input.map(samples => samples.map(sample => sample * 65536 * factor || 0)));
  }
});

test("bundled SoX rounds each input before merge, sequence, or concatenation", async () => {
  for (const mode of ["merge", "sequence", "concatenate"]) {
    const result = await run([[[1, -1]], [[3, -3]], [[5, -5]]], 32,
      ["--combine", mode, "-v", ".5", "/in0.wav", "--volume", ".5", "/in1.wav", "--volume=.5", "/in2.wav"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.channels, mode === "merge" ? [[1, -1], [2, -2], [3, -3]] : [[1, -1, 2, -2, 3, -3]]);
  }
});

test("bundled SoX rounds default mix attenuation before summing three inputs", async () => {
  const samples = [1, -1, 2, -2, 4, -4];
  const result = await run([[samples], [samples], [samples]], 32,
    ["-m", "/in0.wav", "/in1.wav", "/in2.wav"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(result.channels, [[0, 0, 3, -3, 3, -3]]);
});

test("bundled SoX retains mix attenuation across missing channels and shorter inputs", async () => {
  const result = await run([[[-8192, 4096, 8192, -4096]], [[4096, -8192], [2048, -4096]]], 16,
    ["--combine", "mix", "/in0.wav", "/in1.wav"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stderr.includes("Input files don't have the same # channels"), result.stderr);
  assert.deepEqual(result.channels, [
    [-134217728, -134217728, 268435456, -134217728],
    [67108864, -134217728, 0, 0]
  ]);
});

test("bundled SoX owns each gain on its next input and resets it afterward", async () => {
  const result = await run([[[4, -4]], [[6, -6]], [[8, -8]]], 32,
    ["-v", "-1", "/in0.wav", "--volume", ".5", "/in1.wav", "/in2.wav"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(result.channels, [[-4, 4, 3, -3, 8, -8]]);
});

test("bundled SoX clips input gain before mixing opposing full-scale samples", async () => {
  const result = await run([[[1610612736, -1610612736]], [[-1073741824, 1073741824]]], 32,
    ["--combine", "mix", "-v", "2", "/in0.wav", "/in1.wav"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stderr.includes("2 samples"), result.stderr);
  assert.deepEqual(result.channels, [[1073741823, -1073741824]]);
});

test("bundled SoX rejects output-position volume without creating an output", async () => {
  for (const option of ["-v", "--volume"]) {
    const result = await run([[[1]]], 32, ["/in0.wav", option, ".5"]);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("can be given only for an input file"), result.stderr);
  }
});

// Four input occurrences give each input a power-balanced gain of exactly 1/2.
test("bundled SoX retains power-mix gain across missing channels and unequal tails", async () => {
  const a = [-8192, 4096, 8192, -4096, -8192, 4096, 8192, -4096];
  const b = [4096, -8192, 0, 8192, 4096];
  const inputs = [[a], [b, b.map(sample => sample / 2)]];
  for (const args of [
    ["--combine", "mix-power", "/in0.wav", "/in1.wav", "/in0.wav", "/in1.wav"],
    ["--combine=mix-power", "/in1.wav", "/in0.wav", "/in1.wav", "/in0.wav"]
  ]) {
    const result = await run(inputs, 16, args);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(result.stderr.includes("Input files don't have the same # channels"), result.stderr);
    assert.deepEqual(result.channels, [
      [-268435456, -268435456, 536870912, 268435456, -268435456, 268435456, 536870912, -268435456],
      [134217728, -268435456, 0, 268435456, 134217728, 0, 0, 0]
    ]);
  }
});
