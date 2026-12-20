import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../src/audio-ast.js";

async function convert(bits: 32 | 64, channels: number[][], outputBits: 32 | 64,
  output: string[] = [], effects: string[] = []) {
  const fs = createMemoryFuseFileSystem();
  const input = encodeWav({
    sampleRate: 8000,
    channels: channels.map(samples => Float64Array.from(samples, sample => sample / 2 ** 31))
  }, { bitsPerSample: bits, float: true });
  try {
    await writeFuseFile(fs, "/in.wav", input);
    const errors: Uint8Array[] = [];
    const result = await createSoxCommand().execute({
      command: "sox", args: ["/in.wav", "-b", String(outputBits), "-e",
        outputBits === 32 ? "signed-integer" : "floating-point", ...output, "/out.wav", ...effects],
      cwd: "/", env: {}, fs, signal: AbortSignal.timeout(5000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
      stderr: { async write(bytes) { errors.push(bytes.slice()); } }
    });
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    // encodeWav uses the short fmt header, which upstream accepts with a warning.
    assert.equal(Buffer.concat(errors).toString(), "sox WARN wav: wave header missing extended part of fmt chunk\n");
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    const pcm = decodePcm(await readFuseFile(fs, "/out.wav"));
    assert.equal(pcm.sampleRate, 8000);
    return pcm.channels.map(channel => Array.from(channel, sample => sample * 2 ** 31));
  } finally {
    await fs.destroy();
  }
}

// SoX 14.4.2 raw.c converts float32 by truncation and float64 by rounding
// half ties away from zero, before any effect. Integers remain exact.
for (const bits of [32, 64] as const) {
  test(`bundled SoX admits float${bits} as PCM32 before identity and upmix`, async () => {
    const input = [[0.75, 1.75, 2.75, -0.75, -1.75, -2.75, 0.5, -0.5, 0, 1, -1]];
    const expected = bits === 32
      ? [0, 1, 2, 0, -1, -2, 0, 0, 0, 1, -1]
      : [1, 2, 3, -1, -2, -3, 1, -1, 0, 1, -1];
    for (const outputBits of [32, 64] as const) {
      assert.deepEqual(await convert(bits, input, outputBits), [expected]);
      assert.deepEqual(await convert(bits, input, outputBits, [], ["channels", "1"]), [expected]);
      assert.deepEqual(await convert(bits, input, outputBits, ["-c", "3"]), [expected, expected, expected]);
    }
  });

  test(`bundled SoX converts float${bits} before stereo downmix`, async () => {
    // Float64 converts (.625, .125) to (1, 0); mixing then rounds .5 to 1.
    // Float32 truncates both inputs to zero. The second frame is an integer control.
    const input = [[0.625, 2], [0.125, 4]];
    const expected = [[bits === 32 ? 0 : 1, 3]];
    for (const outputBits of [32, 64] as const) {
      assert.deepEqual(await convert(bits, input, outputBits, [], ["channels", "1"]), expected);
      assert.deepEqual(await convert(bits, input, outputBits, ["-c", "1"]), expected);
    }
  });
}
