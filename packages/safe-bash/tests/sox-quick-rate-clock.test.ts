import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../src/audio-ast.js";

// SoX 14.4.2 rate.c cubic_stage_fn: the 8000/11025 step is 3116529557
// in 32.32 units. These PCM32 checkpoints include both padded boundaries
// and non-half-tie samples that differ when using an unquantized double clock.
const checkpoints = [
  [0, [-134217728, -16777216]],
  [1, [25476334, -79675966]],
  [147, [31483169, -44739242]],
  [152, [-40425529, -3005442]],
  [170, [-42932090, -23891364]],
  [176, [58243979, -30853338]],
  [181, [-13643995, 10880463]],
  [188, [-45130769, -61157997]],
  [194, [55260915, -51739260]],
  [199, [-15920250, -10005459]],
  [352, [-43620037, -53628701]],
  [353, [81308318, -75517099]]
] as const;

async function convert(channels: number[][], rate: number, source: string) {
  const fs = createMemoryFuseFileSystem();
  const input = encodeWav({
    sampleRate: 8000,
    channels: channels.map(channel => Float64Array.from(channel, sample => sample / 2 ** 31))
  }, { bitsPerSample: 32 });
  try {
    await writeFuseFile(fs, "/in.wav", input);
    const errors: Uint8Array[] = [];
    const result = await createSoxCommand().execute({
      command: "sox",
      args: ["-D", "-t", "wav", source, "-b", "32", "/out.wav", "rate", "-q", String(rate)],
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
    const pcm = decodePcm(await readFuseFile(fs, "/out.wav"));
    assert.equal(pcm.sampleRate, rate);
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    return pcm.channels.map(channel => Array.from(channel, sample => sample * 2 ** 31));
  } finally {
    await fs.destroy();
  }
}

for (const [source, channels] of [["/in.wav", 1], ["-", 2]] as const) {
  test(`bundled SoX preserves the quick-rate fixed-point clock from ${source}`, async () => {
    const input = Array.from({ length: channels }, (_, channel) =>
      Array.from({ length: 257 }, (_, frame) => ((13 * frame + 7 * channel) % 17 - 8) * 2 ** 24));
    const output = await convert(input, 11025, source);
    assert.equal(output.length, channels);
    for (const channel of output) assert.equal(channel.length, 354);
    for (const [frame, expected] of checkpoints) {
      assert.deepEqual(output.map(channel => channel[frame]), expected.slice(0, channels), `frame ${frame}`);
    }
  });
}

test("bundled SoX preserves binary quick-rate ratios and independent channels", async () => {
  const input = [[16, -32, 48, -64], [-16, 48, -32, 64]];
  assert.deepEqual(await convert(input, 16000, "/in.wav"), [
    [16, -12, -32, 12, 48, -7, -64, -39],
    [-16, 20, 48, 6, -32, 15, 64, 38]
  ]);
  assert.deepEqual(await convert(input, 4000, "/in.wav"), [[16, 48], [-16, -32]]);
});
