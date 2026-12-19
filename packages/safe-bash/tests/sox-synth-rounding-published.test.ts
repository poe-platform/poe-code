import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../src/audio-ast.js";

const samples = [1, -3, 2, -6, 5, -7, 6, -8];

// SoX 14.4.2 synth.c:627–635 combines in PCM32 units, then rounds away
// from zero at half samples. This square cycle is [-.5, -.5, -.5, -.5,
// -.5, -.5, 1, 1] after offset; create/mix use SOX_SAMPLE_MAX = 2147483647.
const synthesis = [
  {
    mode: "create",
    expected: [
      [-1073741824, -1073741824, -1073741824, -1073741824, -1073741824, -1073741824, 2147483647, 2147483647],
      [-1073741824, -1073741824, -1073741824, -1073741824, -1073741824, -1073741824, 2147483647, 2147483647]
    ]
  },
  {
    mode: "mix",
    expected: [
      [-536870911, -536870913, -536870911, -536870915, -536870909, -536870915, 1073741827, 1073741820],
      [-536870912, -536870910, -536870913, -536870909, -536870914, -536870908, 1073741821, 1073741828]
    ]
  },
  { mode: "amod", expected: [[0, -1, 1, -2, 1, -2, 6, -8], [0, 1, -1, 2, -1, 2, -6, 8]] },
  { mode: "fmod", expected: [[-1, 2, -1, 3, -3, 4, 6, -8], [1, -2, 1, -3, 3, -4, -6, 8]] }
];

const cases = [
  ...synthesis.map(({ mode, expected }) => ({
    name: `synth ${mode}`, rate: 8000,
    effects: ["synth", "-n", "square", mode, "1000", "25", "25", "25"],
    channels: [samples, samples.map(sample => -sample)], expected
  })),
  {
    // tremolo.c delegates to synth; its quarter-rate, full-depth gain is
    // [1, .5, 0, .5, 1, .5, 0], including -127 * .5 -> -64.
    name: "tremolo", rate: 11025, effects: ["tremolo", "2756.25", "100"],
    channels: [[65, -65, 127, -127, 0, 1025, -1025]],
    expected: [[65, -33, 0, -64, 0, 513, 0]]
  }
];

for (const source of ["/in.wav", "-"]) {
  for (const { name, rate, effects, channels, expected } of cases) {
    test(`published SoX rounds signed PCM32 halves in ${name} from ${source}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = encodeWav({
        sampleRate: rate,
        channels: channels.map(channel => Float64Array.from(channel, sample => sample / 2 ** 31))
      }, { bitsPerSample: 32 });
      try {
        await writeFuseFile(fs, "/in.wav", input);
        const errors: Uint8Array[] = [];
        const result = await createSoxCommand().execute({
          command: "sox",
          args: ["-D", "-t", "wav", source, "-b", "32", "/out.wav", ...effects],
          cwd: "/", env: {}, fs, signal: new AbortController().signal,
          stdin: (async function* () {
            if (source === "-") {
              for (let offset = 0; offset < input.length; offset += 23) yield input.subarray(offset, offset + 23);
            }
          })(),
          stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
          stderr: { async write(bytes) { errors.push(bytes.slice()); } }
        });
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        assert.equal(Buffer.concat(errors).toString(), "");
        const actual = decodePcm(await readFuseFile(fs, "/out.wav"));
        assert.equal(actual.sampleRate, rate);
        assert.deepEqual(actual.channels.map(channel => Array.from(channel, sample => sample * 2 ** 31)), expected);
        assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
      } finally {
        await fs.destroy();
      }
    });
  }
}
