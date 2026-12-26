import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

const fixture = JSON.parse(readFileSync(new URL("../tests/fixtures/soxi-selectors.json", import.meta.url), "utf8"));
const input = Buffer.from(fixture.input, "base64");

// Recorded native SoX 14.4.2+git20190427-4build4 default report for the
// 300-byte, mono PCM16 WAV: 8000 Hz, 128 samples.
const report = "\nInput File     : 'in.wav'\nChannels       : 1\nSample Rate    : 8000\nPrecision      : 16-bit\nDuration       : 00:00:00.02 = 128 samples ~ 1.2 CDDA sectors\nFile Size      : 300\nBit Rate       : 150k\nSample Encoding: 16-bit Signed Integer PCM\n\n";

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
