import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

const fixture = JSON.parse(readFileSync(new URL("../tests/fixtures/soxi-selectors.json", import.meta.url), "utf8"));
const input = Buffer.from(fixture.input, "base64");

// Recorded native SoX 14.4.2+git20190427-4build4 default report for the
// 300-byte, mono PCM16 WAV: 8000 Hz, 128 samples.
const report = "\nInput File     : 'in.wav'\nChannels       : 1\nSample Rate    : 8000\nPrecision      : 16-bit\nDuration       : 00:00:00.02 = 128 samples ~ 1.2 CDDA sectors\nFile Size      : 300\nBit Rate       : 150k\nSample Encoding: 16-bit Signed Integer PCM\n\n";

// Recorded native SoX 14.4.2+git20190427-4build4: a 1004-byte stereo
// PCM16 WAV at 48000 Hz prints 1.61M; an empty valid WAV prints 0.
for (const [name, sampleRate, channels, samples, bitrate] of [
  ["stereo", 48000, 2, 240, "1.61M"],
  ["empty", 8000, 1, 0, "0"],
  ["mono", 8000, 1, 128, "150k"],
  ["below-mega", 53306, 1, 128, "999k"],
  ["round-to-mega", 53307, 1, 128, "1.00M"],
  ["kilo-zeros", 320, 1, 128, "6.00k"],
  ["giga-zeros", 160000000, 1, 128, "3.00G"],
  ["no-unit", 1, 1, 128, "18.8"],
  ["no-unit-integer", 1, 1, 176, "18"],
]) {
  test(`soxi bitrate matches recorded native SoX through Rust-WASM: ${name}`, async () => {
    const wav = Buffer.alloc(44 + samples * channels * 2);
    wav.write("RIFF", 0);
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(channels, 22);
    wav.writeUInt32LE(sampleRate, 24);
    wav.writeUInt32LE(sampleRate * channels * 2, 28);
    wav.writeUInt16LE(channels * 2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write("data", 36);
    wav.writeUInt32LE(wav.length - 44, 40);
    const shell = await createRustWasmBash({ cwd: "/", forceNative: true, files: { "/in.wav": wav } });
    try {
      for (const command of ["soxi -B in.wav", "sox --i -B in.wav"]) {
        const result = await shell.exec(command);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `${bitrate}\n`, ""], command);
      }
      if (samples > 0) {
        const result = await shell.exec("soxi in.wav");
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        assert.ok(result.stdout.includes(`\nBit Rate       : ${bitrate}\n`), result.stdout);
      }
      assert.equal(shell._companion, null);
    } finally {
      await shell.dispose();
    }
  });
}

test("soxi default WAV report matches recorded native SoX through Rust-WASM", async () => {
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true, files: { "/in.wav": input } });
  try {
    for (const command of ["soxi in.wav", "sox --i in.wav"]) {
      const result = await shell.exec(command);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, report, ""], command);
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});

test("soxi default report totals durations before rounding each file", async () => {
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true, files: { "/in.wav": input, "/second.wav": input } });
  try {
    const result = await shell.exec("soxi in.wav second.wav");
    const expected = report + report.replace("in.wav", "second.wav") + "Total Duration of 2 files: 00:00:00.03\n";
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});

test("soxi scalar WAV flags keep their output without report fields or totals", async () => {
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true, files: { "/in.wav": input } });
  try {
    for (const [flag, stdout] of [
      ["t", "wav\n"], ["r", "8000\n"], ["c", "1\n"], ["s", "128\n"],
      ["d", "00:00:00.02\n"], ["D", "0.016000\n"], ["b", "16\n"],
      ["B", "150k\n"], ["a", ""],
    ]) {
      const command = `soxi -${flag} in.wav in.wav`;
      const result = await shell.exec(command);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout.repeat(2), ""], command);
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});

test("soxi mixed-file summaries count only successfully inspected inputs", async () => {
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true, files: { "/in.wav": input, "/second.wav": input } });
  try {
    for (const command of ["soxi", "sox --i"]) {
      for (const operands of ["in.wav missing.wav", "missing.wav in.wav"]) {
        const result = await shell.exec(`${command} ${operands}`);
        assert.deepEqual([result.exitCode, result.stdout], [1, report]);
        assert.match(result.stderr, /missing\.wav/);
      }
      const result = await shell.exec(`${command} in.wav missing.wav second.wav`);
      const expected = report + report.replace("in.wav", "second.wav") + "Total Duration of 2 files: 00:00:00.03\n";
      assert.deepEqual([result.exitCode, result.stdout], [1, expected]);
      assert.match(result.stderr, /missing\.wav/);
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
