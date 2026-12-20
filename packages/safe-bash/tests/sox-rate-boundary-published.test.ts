import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../src/audio-ast.js";

// SoX 14.4.2 rate.c saves signed PCM32 before remix consumes it. A four-unit
// impulse has non-tie half-phase values -0.25 and 2.25, saved as 0 and 2.
const rateOnly = [0, 0, 0, 0, 0, 2, 4, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
const rateThenGain = [0, 0, 0, 0, 0, 8, 16, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
const gainThenRate = [0, 0, 0, -1, 0, 9, 16, 9, 0, -1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

for (const sampleRate of [8000, 16000]) {
  for (const count of [1, 2]) {
    for (const sign of [1, -1]) {
      test(`bundled SoX rounds quick-rate output before gain (${sampleRate} Hz, ${count} channels, sign ${sign})`, async () => {
        const fs = createMemoryFuseFileSystem();
        const channels = Array.from({ length: count }, (_, channel) =>
          Float64Array.from({ length: 11 }, (_, frame) => frame === 3 + channel * 3 ? sign * 4 / 2 ** 31 : 0));
        const input = encodeWav({ sampleRate, channels }, { bitsPerSample: 32 });
        const rate = ["rate", "-q", String(sampleRate * 2)];
        const gain = ["remix", "-m", ...channels.map((_, channel) => `${channel + 1}v4`)];
        try {
          await writeFuseFile(fs, "/in.wav", input);
          for (const { effects, expected } of [
            { effects: [...rate, ...gain], expected: rateThenGain },
            { effects: rate, expected: rateOnly },
            { effects: [...gain, ...rate], expected: gainThenRate }
          ]) {
            const errors: Uint8Array[] = [];
            const result = await createSoxCommand().execute({
              command: "sox", args: ["/in.wav", "-b", "32", "/out.wav", ...effects],
              cwd: "/", env: {}, fs, signal: AbortSignal.timeout(5000),
              stdin: (async function* () {})(),
              stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
              stderr: { async write(bytes) { errors.push(bytes.slice()); } }
            });
            assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
            assert.equal(Buffer.concat(errors).toString(), "");
            const actual = decodePcm(await readFuseFile(fs, "/out.wav"));
            assert.equal(actual.sampleRate, sampleRate * 2);
            assert.deepEqual(actual.channels.map(samples => Array.from(samples, sample => sample * 2 ** 31)),
              channels.map((_, channel) => expected.map((_, frame) =>
                (expected[frame - channel * 6] ?? 0) * sign || 0)), effects.join(" "));
          }
          assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
        } finally {
          await fs.destroy();
        }
      });
    }
  }
}
