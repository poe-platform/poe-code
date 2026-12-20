import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../src/audio-ast.js";

// SoX 14.4.2 util.h dB_to_linear: exp(db * M_LN10 * .05).
// Recorded PCM32 results distinguish this from pow(10, db / 20) at half-sample
// boundaries. The negative full-scale sample makes the normalization base 1.
const fixtures = [
  {
    db: -20,
    samples: [-2147483648, 5, -5, 15, -15, 25, -25, 35, -35, 0, 1, -1, 2, 4, -4, 6, -6],
    expected: [-214748365, 0, 0, 1, -1, 2, -2, 3, -3, 0, 0, 0, 0, 0, 0, 1, -1]
  },
  {
    db: -40,
    samples: [-2147483648, 50, -50, 150, -150, 250, -250, 350, -350, 0, 1, -1, 2, 49, -49, 51, -51],
    expected: [-21474836, 0, 0, 1, -1, 2, -2, 3, -3, 0, 0, 0, 0, 0, 0, 1, -1]
  }
];

for (const fixture of fixtures) {
  for (const rate of [8000, 16000]) {
    for (const channelCount of [1, 3]) {
      for (const effect of [["gain"], ["norm"], ["gain", "-n"]]) {
        test(`bundled SoX ${effect.join(" ")} ${fixture.db} uses exponential gain (${rate} Hz, ${channelCount} channels)`, async () => {
          const fs = createMemoryFuseFileSystem();
          // Only the first channel has the normalization anchor; the others
          // must share its gain rather than independently normalizing their peaks.
          const channels = Array.from({ length: channelCount }, (_, channel) =>
            fixture.samples.map((sample, frame) => channel > 0 && frame === 0 ? 0 : sample));
          const expected = Array.from({ length: channelCount }, (_, channel) =>
            fixture.expected.map((sample, frame) => channel > 0 && frame === 0 ? 0 : sample));
          const input = encodeWav({
            sampleRate: rate,
            channels: channels.map(channel => Float64Array.from(channel, sample => sample / 2 ** 31))
          }, { bitsPerSample: 32 });
          try {
            await writeFuseFile(fs, "/in.wav", input);
            const errors: Uint8Array[] = [];
            let reserved = 0;
            let peakMemory = 0;
            const result = await createSoxCommand({ limits: { maxFileBytes: 32768 } }).execute({
              command: "sox", cwd: "/", env: {}, fs,
              args: ["/in.wav", "-b", "32", "/out.wav", ...effect, String(fixture.db)],
              signal: new AbortController().signal,
              stdin: (async function* () {})(),
              stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
              stderr: { async write(bytes) { errors.push(bytes.slice()); } },
              memoryBudget: { reserve(bytes) {
                reserved += bytes;
                peakMemory = Math.max(peakMemory, reserved);
                return () => { reserved -= bytes; };
              } }
            });
            assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
            assert.equal(Buffer.concat(errors).toString(), "");
            assert.ok(peakMemory > 0, "WASM memory is admitted through the shared budget");
            assert.equal(reserved, 0, "memory reservations are released");
            const output = decodePcm(await readFuseFile(fs, "/out.wav"));
            assert.equal(output.sampleRate, rate);
            assert.deepEqual(output.channels.map(channel => Array.from(channel, sample => sample * 2 ** 31)), expected);
            assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
          } finally {
            await fs.destroy();
          }
        });
      }
    }
  }
}
