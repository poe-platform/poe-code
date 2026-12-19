import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../src/audio-ast.js";

const channels = [
  Float64Array.from({ length: 16 }, (_, i) => (i % 7 - 3) / 16),
  Float64Array.from({ length: 16 }, (_, i) => (3 - i % 5) / 16)
];

async function run(effects: string[], samples = channels) {
  const fs = createMemoryFuseFileSystem();
  const input = encodeWav({ sampleRate: 8000, channels: samples }, { bitsPerSample: 32 });
  try {
    await writeFuseFile(fs, "/in.wav", input);
    const errors: Uint8Array[] = [];
    const result = await createSoxCommand().execute({
      command: "sox", cwd: "/", env: {}, fs,
      args: ["-D", "/in.wav", "-b", "32", "/out.wav", ...effects],
      signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
      stderr: { async write(bytes) { errors.push(bytes.slice()); } }
    });
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    const bytes = result.exitCode ? undefined : await readFuseFile(fs, "/out.wav");
    if (result.exitCode) await assert.rejects(readFuseFile(fs, "/out.wav"));
    return { ...result, bytes, stderr: Buffer.concat(errors).toString() };
  } finally {
    await fs.destroy();
  }
}

// SoX 14.4.2 effects_i.c: equal temperament relative to A4 = 440 Hz.
// Numeric controls keep this a public command/parser check, not a DSP oracle.
for (const [note, semitones, hz] of [
  ["A4", "%0", "440"],
  ["A5", "%12", "880"],
  ["Ab4", "%-1", "415.3046975799451"],
  ["C#4", "%-8", "277.1826309768721"]
] as const) {
  for (const effect of ["equalizer", "highpass", "lowpass"] as const) {
    test(`bundled SoX ${effect} accepts ${note} and ${semitones}`, async () => {
      const args = (frequency: string) => effect === "equalizer"
        ? [effect, frequency, "1q", "0", "trim", "2s", "9s", "reverse"]
        : [effect, "-1", frequency];
      const control = await run(args(hz));
      assert.equal(control.exitCode, 0, control.stderr);
      if (effect === "equalizer") {
        assert.deepEqual(decodePcm(control.bytes!), {
          sampleRate: 8000, channels: channels.map(channel => channel.slice(2, 11).reverse())
        });
      }
      for (const frequency of [note, semitones] as const) {
        const result = await run(args(frequency));
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(result.bytes, control.bytes);
      }
    });
  }
}

test("bundled SoX retains numeric/k cutoffs and applies nonzero equalizer gain", async () => {
  const control = await run(["equalizer", "440", "1q", "6"]);
  assert.equal(control.exitCode, 0, control.stderr);
  assert.notDeepEqual(decodePcm(control.bytes!).channels, channels);
  for (const frequency of ["A", "A4", "%0", ".44k"] as const) {
    const result = await run(["equalizer", frequency, "1q", "6"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.bytes, control.bytes);
  }
});

test("bundled SoX note cutoffs preserve exact stereo silence", async () => {
  const silence = [new Float64Array(16), new Float64Array(16)];
  for (const effect of ["highpass", "lowpass"] as const) {
    const result = await run([effect, "-1", "A4"], silence);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(decodePcm(result.bytes!), { sampleRate: 8000, channels: silence });
  }
});

for (const [effect, frequency] of [
  ["equalizer", "H4"], ["equalizer", "A#x"], ["equalizer", "%"],
  ["highpass", "A10"], ["highpass", "%nope"], ["highpass", "%1e6"],
  ["lowpass", "A9"], ["lowpass", "%-1e6"]
] as const) {
  test(`bundled SoX rejects ${effect} cutoff ${frequency} without producing output`, async () => {
    const result = await run(effect === "equalizer"
      ? [effect, frequency, "1q", "0"] : [effect, "-1", frequency]);
    assert.notEqual(result.exitCode, 0, result.stderr);
    assert.ok(result.stderr.includes("sox FAIL"), result.stderr);
  });
}
