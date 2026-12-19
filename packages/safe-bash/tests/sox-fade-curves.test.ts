import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../src/audio-ast.js";

// SoX 14.4.2 fade.c: t is triangular, l (also the default) is logarithmic.
// Recorded signed PCM32 samples include truncation toward zero for each channel.
const tails = [
  [1073741824, -1073741824, 1073741824, -1073741824],
  [536870912, -536870912, 536870912, -536870912]
];
const logarithmic = [[10737, -190941, 3395469, -60380940], [5368, -95470, 1697734, -30190470]];
const cases = [
  { args: ["t", "4s"], leading: [[0, -268435456, 536870912, -805306368], [0, -134217728, 268435456, -402653184]] },
  { args: ["l", "4s"], leading: logarithmic },
  { args: ["4s"], leading: logarithmic },
  { args: ["p", "4s"], leading: [[0, -469762048, 805306368, -1006632960], [0, -234881024, 402653184, -503316480]] },
  { args: ["t", "0s"], leading: tails },
  { args: ["l", "0s"], leading: tails }
];

for (const channelCount of [1, 2]) {
  test(`bundled SoX selects triangular and logarithmic fades for ${channelCount} channels`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const input = encodeWav({
        sampleRate: 8000,
        channels: tails.slice(0, channelCount).map(tail => Float64Array.from([...tail, ...tail], sample => sample / 2 ** 31))
      }, { bitsPerSample: 32 });
      await writeFuseFile(fs, "/in.wav", input);
      for (const { args, leading } of cases) {
        const errors: Uint8Array[] = [];
        const result = await createSoxCommand().execute({
          command: "sox", args: ["/in.wav", "/out.wav", "fade", ...args],
          cwd: "/", env: {}, fs, signal: new AbortController().signal,
          stdin: (async function* () {})(),
          stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
          stderr: { async write(bytes) { errors.push(bytes.slice()); } }
        });
        const label = `fade ${args.join(" ")}`;
        assert.equal(result.exitCode, 0, `${label}: ${Buffer.concat(errors).toString()}`);
        assert.equal(Buffer.concat(errors).toString(), "", label);
        const output = decodePcm(await readFuseFile(fs, "/out.wav"));
        assert.equal(output.sampleRate, 8000, label);
        assert.deepEqual(output.channels.map(channel => Array.from(channel, sample => sample * 2 ** 31)),
          leading.slice(0, channelCount).map((head, channel) => [...head, ...tails[channel]!]), label);
      }
      assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    } finally {
      await fs.destroy();
    }
  });
}
