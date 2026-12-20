import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../src/audio-ast.js";

// SoX 14.4.2 biquad.c retains double-precision feedback and emits signed PCM32.
// These exact samples distinguish stage rounding from rounded feedback and from
// deferring rounding until the final WAV encoder.
const quiet = [[1, -1, 0, 2, -2, 3, -3, 0], [2, -2, 3, -3, 0, 1, -1, 0]];
const lowpass = [[1, 0, 0, 1, -1, 1, -1, 0], [1, -1, 1, -1, 0, 0, 0, 0]];
const fixtures = [
  {
    name: "mono lowpass to highpass",
    input: [quiet[0]!], first: ["lowpass", "-1", "1000"], second: ["highpass", "-1", "500"],
    intermediate: [lowpass[0]!], expected: [lowpass[0]!]
  },
  {
    name: "stereo lowpass to highpass",
    input: quiet, first: ["lowpass", "-1", "1000"], second: ["highpass", "-1", "500"],
    intermediate: lowpass, expected: lowpass
  },
  {
    name: "stereo lowpass to equalizer",
    input: quiet, first: ["lowpass", "-1", "1000"], second: ["equalizer", "500", "1q", "12"],
    intermediate: lowpass,
    expected: [[1, 0, 0, 1, -1, 1, -1, -1], [1, -1, 1, -1, 0, 0, 0, 0]]
  },
  {
    name: "stereo equalizer to highpass",
    input: quiet, first: ["equalizer", "1000", "1q", "12"], second: ["highpass", "-1", "500"],
    intermediate: [[1, -1, -1, 2, -2, 3, -3, -2], [3, -2, 3, -4, -2, 1, 0, 1]],
    expected: [[1, -1, -1, 2, -2, 3, -3, -1], [3, -2, 3, -4, -1, 2, 0, 1]]
  },
  // SoX 14.4.2 coefficient/recurrence fixtures, retaining unrounded feedback.
  // At these amplitudes gain 6 and remix v2 produce the same exact PCM32 samples.
  ...[
    {
      first: ["lowpass", "-1", "1000"],
      intermediate: [[1, 0, 1, -1, 3, -2, 9, -6, -2, -2, 1, -1, 3, -2, 9, -6, -2],
        [-1, 1, -1, 3, -2, 9, -6, -2, -2, 1, -1, 3, -2, 9, -6, -2, -2]]
    },
    {
      first: ["lowpass", "-2", "1142.857142857143", ".5q"],
      intermediate: [[0, 0, 0, 0, 1, 1, 2, 2, 0, -3, -1, -1, 0, 1, 2, 2, 0],
        [0, 0, 0, 1, 1, 2, 2, 0, -3, -1, -1, 0, 1, 2, 2, 0, -3]]
    },
    {
      first: ["highpass", "-1", "1000"],
      intermediate: [[1, -1, 2, -3, 6, -8, 15, -21, 5, 1, 3, -3, 6, -7, 16, -21, 5],
        [-1, 3, -3, 6, -8, 15, -21, 5, 1, 3, -3, 6, -7, 16, -21, 5, 1]]
    },
    {
      first: ["highpass", "-2", "1142.857142857143", ".5q"],
      intermediate: [[0, -1, 2, -3, 5, -7, 13, -19, 11, 0, 2, -4, 5, -7, 13, -19, 11],
        [0, 2, -3, 5, -7, 13, -19, 11, 0, 2, -4, 5, -7, 13, -19, 11, 0]]
    }
  ].flatMap(({ first, intermediate }) => [["gain", "6"], ["remix", "1v2", "2v2"]].map(second => ({
    name: `stereo ${first.join(" ")} to ${second[0]}`,
    input: [[1, -1, 3, -3, 7, -7, 19, -19, 1, -1, 3, -3, 7, -7, 19, -19, 1],
      [-1, 3, -3, 7, -7, 19, -19, 1, -1, 3, -3, 7, -7, 19, -19, 1, -1]],
    first, second, intermediate,
    expected: intermediate.map(channel => channel.map(sample => sample * 2))
  }))),
  // Recorded SoX 14.4.2 responses. Gain 60 amplifies a missing PCM32 boundary.
  ...[
    { first: ["allpass", "1000", "2q"], samples: [1, -1, 3, -3, 6, -7, 16, -19, 8, 3, 1, -7, 2, -9, 17, -17, 10] },
    { first: ["bandpass", "1000", "2q"], samples: [0, 0, 0, 0, 0, 0, 1, 0, -4, -2, 1, 2, 2, 1, 1, -1, -5] },
    { first: ["bandpass", "-c", "1000", "2q"], samples: [0, 0, 0, 0, 1, 0, 3, 0, -7, -4, 2, 4, 5, 2, 2, -2, -9] },
    { first: ["bandreject", "1000", "2q"], samples: [1, -1, 3, -3, 7, -7, 18, -19, 5, 1, 2, -5, 5, -8, 18, -18, 6] }
  ].map(({ first, samples }) => ({
    name: `${first.join(" ")} to gain`,
    input: [[1, -1, 3, -3, 7, -7, 19, -19, 1, -1, 3, -3, 7, -7, 19, -19, 1]],
    first, second: ["gain", "60"], intermediate: [samples],
    expected: [samples.map(sample => sample * 1000)]
  }))
];

for (const fixture of fixtures) {
  for (const source of ["/in.wav", "-"]) {
    test(`bundled SoX quantizes ${fixture.name} from ${source}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = encodeWav({ sampleRate: 8000,
        channels: fixture.input.map(samples => Float64Array.from(samples, sample => sample / 2 ** 31))
      }, { bitsPerSample: 32 });
      try {
        await writeFuseFile(fs, "/in.wav", input);
        for (const [from, to, effects, expected] of [
          [source, "/chain.wav", [...fixture.first, ...fixture.second], fixture.expected],
          [source, "/stage.wav", fixture.first, fixture.intermediate],
          ["/stage.wav", "/split.wav", fixture.second, fixture.expected]
        ] as const) {
          const errors: Uint8Array[] = [];
          const result = await createSoxCommand().execute({
            command: "sox",
            args: ["-D", "-t", "wav", from, "-b", "32", "-e", "signed-integer", to, ...effects],
            cwd: "/", env: {}, fs, signal: new AbortController().signal,
            stdin: (async function* () {
              if (from === "-") for (let offset = 0; offset < input.length; offset += 41)
                yield input.subarray(offset, offset + 41);
            })(),
            stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
            stderr: { async write(bytes) { errors.push(bytes.slice()); } }
          });
          const stderr = Buffer.concat(errors).toString();
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, "");
          const pcm = decodePcm(await readFuseFile(fs, to));
          assert.equal(pcm.sampleRate, 8000);
          assert.deepEqual(pcm.channels.map(channel => Array.from(channel, sample => sample * 2 ** 31)), expected, to);
        }
        assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
      } finally {
        await fs.destroy();
      }
    });
  }
}
