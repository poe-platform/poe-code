import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../src/audio-ast.js";

const small = Array.from({ length: 33 }, (_, index) => index % 2 ? -1 : 1);
const larger = [257, -257, 257, -257, 257, -257, 257, -257, 257];

// SoX 14.4.2 fade.c assigns each fade output directly to sox_sample_t,
// truncating toward zero before the next effect. Keep its half-sine arithmetic:
// (1 - cos(pi / 2)) / 2 is slightly below .5, so two fades map 257 to 63.
const cases = [
  ...["q", "h"].map(shape => ({
    name: `${shape} signed unit samples`, samples: small,
    effects: ["fade", shape, "8s"], expected: [...new Array<number>(8).fill(0), ...small.slice(8)]
  })),
  {
    name: "quarter-sine chain", samples: larger,
    effects: ["fade", "q", "8s", "fade", "q", "8s"],
    expected: [0, -9, 37, -78, 127, -177, 218, -247, 257]
  },
  {
    name: "half-sine chain", samples: larger,
    effects: ["fade", "h", "8s", "fade", "h", "8s"],
    expected: [0, 0, 5, -24, 63, -122, 186, -237, 257]
  },
  {
    name: "zero-duration identity", samples: [1, -1, 257, -257, 2147483647, -2147483648],
    effects: ["fade", "q", "0s", "fade", "h", "0s"],
    expected: [1, -1, 257, -257, 2147483647, -2147483648]
  }
];

for (const source of ["/in.wav", "-"]) {
  test(`bundled SoX truncates each fade before the next effect from ${source}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const { name, samples, effects, expected } of cases) {
        // Exercise mono small samples and independent stereo chain samples.
        const channels = samples === larger ? [samples, samples.map(sample => -sample)] : [samples];
        const input = encodeWav({
          sampleRate: 8000,
          channels: channels.map(channel => Float64Array.from(channel, sample => sample / 2 ** 31))
        }, { bitsPerSample: 32 });
        await writeFuseFile(fs, "/in.wav", input);
        const errors: Uint8Array[] = [];
        const result = await createSoxCommand().execute({
          command: "sox",
          args: ["-t", "wav", source, "-b", "32", "/out.wav", ...effects],
          cwd: "/", env: {}, fs, signal: new AbortController().signal,
          stdin: (async function* () {
            if (source === "-") {
              for (let offset = 0; offset < input.length; offset += 23) yield input.subarray(offset, offset + 23);
            }
          })(),
          stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
          stderr: { async write(bytes) { errors.push(bytes.slice()); } }
        });
        assert.equal(result.exitCode, 0, `${name}: ${Buffer.concat(errors).toString()}`);
        assert.equal(Buffer.concat(errors).toString(), "", name);
        const actual = decodePcm(await readFuseFile(fs, "/out.wav"));
        assert.equal(actual.sampleRate, 8000, name);
        assert.deepEqual(actual.channels.map(channel => Array.from(channel, sample => sample * 2 ** 31)),
          channels.length === 2 ? [expected, expected.map(sample => sample === 0 ? 0 : -sample)] : [expected], name);
        assert.deepEqual(await readFuseFile(fs, "/in.wav"), input, name);
      }
    } finally {
      await fs.destroy();
    }
  });
}
