import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../src/audio-ast.js";

const channels = Array.from({ length: 4 }, (_, channel) =>
  Float64Array.from({ length: 8 }, (_, frame) =>
    (frame % 2 ? -1 : 1) * (1000 * (channel + 1) + 31 * frame) / 32768));
const input = encodeWav({ sampleRate: 8000, channels }, { bitsPerSample: 16 });

// SoX 14.4.2 remix.c: i applies -dB_to_linear(gain), including channel ranges.
const attenuated = -(10 ** (-6 / 20));
const amplified = -(10 ** (6 / 20));
const selections = [
  { spec: "1i-6,2", weights: [attenuated, 1, 0, 0] },
  { spec: "1i0", weights: [-1, 0, 0, 0] },
  { spec: "1i+6", weights: [amplified, 0, 0, 0] },
  { spec: "1i,2", weights: [-1, 1, 0, 0] },
  { spec: "1-2i-6", weights: [attenuated, attenuated, 0, 0] },
  { spec: "4-2i+6", weights: [0, amplified, amplified, amplified] },
  { spec: "3-i0", weights: [0, 0, -1, -1] },
  { spec: "2", weights: [0, 1, 0, 0] },
  { spec: "1,2", weights: [0.5, 0.5, 0, 0] },
  { spec: "1v0.25,2p-6", weights: [0.25, -attenuated, 0, 0] },
  { spec: "1,1,2", weights: [2 / 3, 1 / 3, 0, 0] }
];

for (const source of ["/in.wav", "-"]) {
  test(`bundled SoX preserves inverted dB remix gains from ${source}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.wav", input);
      for (const { options, rows } of [
        { options: [], rows: selections },
        { options: ["-m"], rows: [
          { spec: "1,2", weights: [1, 1, 0, 0] },
          { spec: "1i-6,2v0.25", weights: [attenuated, 0.25, 0, 0] }
        ] }
      ]) {
        const errors: Uint8Array[] = [];
        const result = await createSoxCommand().execute({
          command: "sox",
          args: ["-t", "wav", source, "-b", "32", "-e", "signed-integer", "/out.wav",
            "remix", ...options, ...rows.map(row => row.spec)],
          cwd: "/", env: {}, fs, signal: new AbortController().signal,
          stdin: (async function* () {
            if (source === "-") {
              for (let offset = 0; offset < input.length; offset += 37)
                yield input.subarray(offset, offset + 37);
            }
          })(),
          stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
          stderr: { async write(bytes) { errors.push(bytes.slice()); } }
        });
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        assert.equal(Buffer.concat(errors).toString(), "");
        const actual = decodePcm(await readFuseFile(fs, "/out.wav"));
        assert.equal(actual.sampleRate, 8000);
        assert.equal(actual.channels.length, rows.length);
        for (const [index, { spec, weights }] of rows.entries()) {
          assert.equal(actual.channels[index]!.length, 8);
          for (let frame = 0; frame < 8; frame++) {
            const sum = weights.reduce((total, weight, channel) =>
              total + weight * channels[channel]![frame]! * 2 ** 31, 0);
            const expected = Math.trunc(sum + (sum < 0 ? -0.5 : 0.5));
            const sample = actual.channels[index]![frame]! * 2 ** 31;
            assert.ok(Math.abs(sample - expected) <= 1,
              `${spec}, frame ${frame}: ${sample} != ${expected}`);
          }
        }
      }
      assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    } finally {
      await fs.destroy();
    }
  });
}
