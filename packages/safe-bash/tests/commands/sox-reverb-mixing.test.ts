import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";
import { createSoxCommand } from "../../src/commands/sox/index.js";

// Recorded from the float32 operations in SoX 14.4.2 reverb.c and
// SOX_FLOAT_32BIT_TO_SAMPLE in sox.h, using descending circular buffers.
// Stereo adds both wet floats before averaging, then rounds the dry/wet
// mix to float32 and truncates to PCM32. Frames 255/257 overlap dry and wet.
const fixtures = [
  { channels: 1, wet: false, samples: [
    [0, 134217728], [20, 2013265], [61, -1494036], [255, -63930368],
    [257, 2213270], [275, 760570], [277, 520613], [511, -1411043]
  ] },
  { channels: 1, wet: true, samples: [
    [0, 0], [20, 2013265], [61, -1494036], [255, 3178496],
    [257, 2213270], [275, 760570], [277, 520613], [511, -1411043]
  ] },
  { channels: 2, wet: false, samples: [
    [0, 134217728, 0], [20, 1006632, 1006632], [61, -90653, 908363],
    [255, -65262704, 1036824], [257, 2052542, -67320176],
    [275, -1158727, -250064], [277, -1306986, 137366], [511, -1624910, 140940]
  ] },
  { channels: 2, wet: true, samples: [
    [0, 0, 0], [20, 1006632, 1006632], [61, -90653, 908363],
    [255, 1846158, 1036824], [257, 2052542, -211314],
    [275, -1158727, -250064], [277, -1306986, 137366], [511, -1624910, 140940]
  ] }
];

for (const { channels: count, wet, samples } of fixtures) {
  for (const source of ["/in.wav", "-"]) {
    test(`bundled SoX reverb mixes exact PCM32: ${count} channels, wet=${wet}, ${source}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const channels = Array.from({ length: count }, (_, c) => {
        const channel = new Float64Array(512);
        channel[c ? 7 : 0] = 134217728 / 2 ** 31;
        channel[c ? 257 : 255] = -67108864 / 2 ** 31;
        return channel;
      });
      const input = encodeWav({ sampleRate: 8000, channels }, { bitsPerSample: 32 });
      try {
        await writeFuseFile(fs, "/in.wav", input);
        const errors: Uint8Array[] = [];
        const result = await createSoxCommand({ limits: {
          maxInputBytes: 8192, maxOutputBytes: 8192, maxOperations: 256, timeoutMs: 5000
        } }).execute({
          command: "sox", cwd: "/", env: {}, fs,
          args: ["-t", "wav", source, "-b", "32", "-c", String(count), "/out.wav",
            "reverb", ...(wet ? ["-w"] : []), "50", "50", "0", count === 1 ? "0" : "100", "0", "0"],
          signal: AbortSignal.timeout(5000),
          stdin: (async function* () {
            if (source === "-") for (let offset = 0; offset < input.length; offset += 43)
              yield input.subarray(offset, offset + 43);
          })(),
          stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
          stderr: { async write(bytes) { errors.push(bytes.slice()); } }
        });
        const stderr = Buffer.concat(errors).toString();
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const actual = decodePcm(await readFuseFile(fs, "/out.wav"));
        assert.equal(actual.sampleRate, 8000);
        assert.equal(actual.channels.length, count);
        for (const channel of actual.channels) {
          assert.equal(channel.length, 512);
          if (wet) assert.deepEqual(channel.slice(0, 20), new Float64Array(20));
        }
        for (const [frame, ...expected] of samples) {
          assert.deepEqual(actual.channels.map(channel => channel[frame!]! * 2 ** 31),
            expected, `frame ${frame}`);
        }
        assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
      } finally {
        await fs.destroy();
      }
    });
  }
}
