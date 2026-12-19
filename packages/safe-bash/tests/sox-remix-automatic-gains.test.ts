import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../src/audio-ast.js";

const channels = Array.from({ length: 4 }, (_, channel) =>
  Float64Array.from({ length: 8 }, (_, frame) =>
    (frame % 2 ? -1 : 1) * (1000 * (channel + 1) + 31 * frame) / 32768));
const input = encodeWav({ sampleRate: 8000, channels }, { bitsPerSample: 16 });

// SoX 14.4.2 remix.c parse: automatic/power gain applies only to unspecified
// weights (HUGE_VAL), including expanded ranges and repeated references.
// https://github.com/chirlu/sox/blob/sox-14.4.2/src/remix.c
const cases: { options: string[]; rows: { spec: string; weights: number[] }[] }[] = [
  { options: [], rows: [
    { spec: "2", weights: [0, 1, 0, 0] },
    { spec: "1,2", weights: [.5, .5, 0, 0] },
    { spec: "1-4", weights: [.25, .25, .25, .25] },
    { spec: "0", weights: [0, 0, 0, 0] },
    { spec: "4-2", weights: [0, 1 / 3, 1 / 3, 1 / 3] },
    { spec: "2-", weights: [0, 1 / 3, 1 / 3, 1 / 3] },
    { spec: "1,1,2", weights: [2 / 3, 1 / 3, 0, 0] },
    { spec: "1v0.25,2", weights: [.25, 1, 0, 0] },
    { spec: "1p-6,2", weights: [10 ** (-6 / 20), 1, 0, 0] },
    { spec: "1v,2p,3i", weights: [1, 1, -1, 0] }
  ] },
  { options: ["-m"], rows: [{ spec: "1,2", weights: [1, 1, 0, 0] }] },
  { options: ["-p"], rows: [{ spec: "1,2", weights: [1 / Math.sqrt(2), 1 / Math.sqrt(2), 0, 0] }] }
];
for (const power of [false, true]) {
  const pair = power ? 1 / Math.sqrt(2) : .5;
  const triple = power ? 1 / Math.sqrt(3) : 1 / 3;
  cases.push({ options: power ? ["-a", "-p"] : ["-a"], rows: [
    { spec: "1v0.25,2", weights: [.25, pair, 0, 0] },
    { spec: "1p-6,2", weights: [10 ** (-6 / 20), pair, 0, 0] },
    { spec: "1i-6,2", weights: [-(10 ** (-6 / 20)), pair, 0, 0] },
    { spec: "1-2v0.25,3", weights: [.25, .25, triple, 0] },
    { spec: "2-1v0.25,3", weights: [.25, .25, triple, 0] },
    { spec: "3-v0.25,1", weights: [triple, 0, .25, .25] },
    { spec: "1v0.25,1,2", weights: [.25 + triple, triple, 0, 0] },
    { spec: "1v0.25,2v0.5", weights: [.25, .5, 0, 0] }
  ] });
}

for (const source of ["/in.wav", "-"]) {
  test(`bundled SoX preserves explicit gains with automatic remix balancing from ${source}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.wav", input);
      for (const { options, rows } of cases) {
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
        for (const [channel, { spec, weights }] of rows.entries()) {
          assert.equal(actual.channels[channel]!.length, 8);
          for (let frame = 0; frame < 8; frame++) {
            const sum = weights.reduce((value, weight, index) =>
              value + weight * channels[index]![frame]! * 2 ** 31, 0);
            // SOX_ROUND_CLIP_COUNT rounds away from zero; these samples never clip.
            const expected = Math.trunc(sum + (sum < 0 ? -.5 : .5));
            assert.equal(actual.channels[channel]![frame]! * 2 ** 31, expected,
              `remix ${options.join(" ")} ${spec}, frame ${frame}`);
          }
        }
      }
      assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    } finally {
      await fs.destroy();
    }
  });
}
