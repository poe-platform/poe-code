import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../src/audio-ast.js";

// SoX 14.4.2 pad.c inserts silence at original input-frame positions.
// Explicit frame order keeps later insertions independent of earlier padding.
const cases = [
  { args: ["pad", "2s@3s"], frames: [0, 1, 2, null, null, 3, 4, 5, 6, 7] },
  { args: ["pad", "1s@2s", "2s@6s"], frames: [0, 1, null, 2, 3, 4, 5, null, null, 6, 7] },
  { args: ["pad", "1s@2s", "2s@+4s"], frames: [0, 1, null, 2, 3, 4, 5, null, null, 6, 7] },
  { args: ["pad", "1s@2s", "2s@-2s"], frames: [0, 1, null, 2, 3, 4, 5, null, null, 6, 7] },
  { args: ["pad", "2s", "3s"], frames: [null, null, 0, 1, 2, 3, 4, 5, 6, 7, null, null, null] },
  { args: ["pad", "2s", "1s", "reverse"], frames: [null, 7, 6, 5, 4, 3, 2, 1, 0, null, null] },
  { args: ["trim", "1s", "2s", "2s", "3s", "pad", "1s@2s", "2s@+3s"], frames: [1, 2, null, 5, 6, 7, null, null] },
  { args: ["trim", "=1s", "=3s", "=5s", "=8s", "pad", "1s@2s", "2s@+3s"], frames: [1, 2, null, 5, 6, 7, null, null] },
  { args: ["trim", "-7s", "-5s", "-3s", "-0s", "pad", "1s@2s", "2s@+3s"], frames: [1, 2, null, 5, 6, 7, null, null] }
];

for (const source of ["/in.wav", "-"]) {
  test(`bundled SoX inserts positioned silence from ${source}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const channels = [
      [-536870912, -402653184, -268435456, -134217728, 0, 134217728, 268435456, 402653184],
      [268435456, 201326592, 134217728, 67108864, 0, -67108864, -134217728, -201326592]
    ];
    const input = encodeWav({
      sampleRate: 8000,
      channels: channels.map(channel => Float64Array.from(channel, sample => sample / 2 ** 31))
    }, { bitsPerSample: 32 });
    try {
      await writeFuseFile(fs, "/in.wav", input);
      for (const { args, frames } of cases) {
        const errors: Uint8Array[] = [];
        const result = await createSoxCommand().execute({
          command: "sox", args: [...(source === "-" ? ["-t", "wav"] : []), source, "/out.wav", ...args],
          cwd: "/", env: {}, fs, signal: new AbortController().signal,
          stdin: (async function* () { if (source === "-") yield input; })(),
          stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
          stderr: { async write(bytes) { errors.push(bytes.slice()); } }
        });
        const label = args.join(" ");
        assert.equal(result.exitCode, 0, `${label}: ${Buffer.concat(errors).toString()}`);
        assert.equal(Buffer.concat(errors).toString(), "", label);
        const output = decodePcm(await readFuseFile(fs, "/out.wav"));
        assert.equal(output.sampleRate, 8000, label);
        assert.deepEqual(output.channels.map(channel => Array.from(channel, sample => sample * 2 ** 31)),
          channels.map(channel => frames.map(frame => frame === null ? 0 : channel[frame])), label);
      }
      assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    } finally {
      await fs.destroy();
    }
  });
}
