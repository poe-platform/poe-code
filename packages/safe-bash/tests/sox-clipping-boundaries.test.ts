import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../src/audio-ast.js";

// SoX 14.4.2 SOX_ROUND_CLIP_COUNT: +2^31 clips, -2^31 is representable,
// and values less than half a PCM32 unit below the minimum round into range.
const cases = [
  {
    name: "positive full scale",
    channels: [[16384, 0, -8192, 4096]], bits: 16 as const,
    effects: ["gain", "6.020599913279624"],
    expected: [2147483647, 0, -1073741824, 536870912], clips: 1, effect: "gain"
  },
  {
    name: "both full-scale endpoints and overflow",
    channels: [[16384, -16384, 8192, -8192, 0, 32767, -32768, 512]], bits: 16 as const,
    effects: ["gain", "6.020599913279624"],
    expected: [2147483647, -2147483648, 1073741824, -1073741824, 0, 2147483647, -2147483648, 67108864],
    clips: 3, effect: "gain"
  },
  ...[0, 0.125, 0.375, 0.75].map(offset => ({
    name: `negative full scale minus ${offset} PCM32 units`,
    channels: [[-1073741824]], bits: 32 as const,
    effects: ["gain", String(20 * Math.log10(2 + offset / 1073741824))],
    expected: [-2147483648], clips: offset < 0.5 ? 0 : 1, effect: "gain"
  })),
  ...[[], ["trim", "0"], ["rate", "8000"], ["trim", "0", "rate", "8000"]].map(between => ({
    name: `remix clips before subtraction (${between.join(" ") || "adjacent"})`,
    channels: [[1073741824], [2147483647]], bits: 32 as const,
    effects: ["remix", "1v2", "2", ...between, "remix", "1,2v-1"],
    expected: [0], clips: 1, effect: "remix"
  }))
];

for (const source of ["/in.wav", "-"]) {
  for (const fixture of cases) {
    test(`bundled SoX ${fixture.name} from ${source}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = encodeWav({
        sampleRate: 8000,
        channels: fixture.channels.map(samples => Float64Array.from(samples, sample => sample / 2 ** (fixture.bits - 1)))
      }, { bitsPerSample: fixture.bits });
      try {
        await writeFuseFile(fs, "/in.wav", input);
        const errors: Uint8Array[] = [];
        const result = await createSoxCommand().execute({
          command: "sox",
          args: ["-D", "-t", "wav", source, "-b", "32", "-e", "signed-integer", "/out.wav", ...fixture.effects],
          cwd: "/", env: {}, fs, signal: new AbortController().signal,
          stdin: (async function* () {
            if (source === "-") {
              yield input.subarray(0, 47);
              yield input.subarray(47);
            }
          })(),
          stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
          stderr: { async write(bytes) { errors.push(bytes.slice()); } }
        });
        const stderr = Buffer.concat(errors).toString();
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, fixture.clips
          ? `sox WARN ${fixture.effect}: ${fixture.effect} clipped ${fixture.clips} samples; decrease volume?\n`
          : "");
        const pcm = decodePcm(await readFuseFile(fs, "/out.wav"));
        assert.equal(pcm.sampleRate, 8000);
        assert.equal(pcm.channels.length, 1);
        assert.deepEqual(Array.from(pcm.channels[0]!, sample => sample * 2 ** 31), fixture.expected);
        assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
      } finally {
        await fs.destroy();
      }
    });
  }
}
