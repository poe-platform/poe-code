import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../src/audio-ast.js";

// SoX 14.4.2 biquads.c uses exp(gain / 40 * log(10.)): sample 196
// rounds to 2112573813. Replacing exp with pow rounds it to 2112573814.
for (const channelCount of [1, 2]) {
  for (const source of ["/in.wav", "-"]) {
    test(`bundled SoX equalizer rounds exponential gain (${channelCount} channels, ${source})`, async () => {
      const fs = createMemoryFuseFileSystem();
      const channels = Array.from({ length: channelCount }, (_, channel) => {
        const samples = new Float64Array(512);
        if (channel === 0) samples.fill(0.5, 0, 32);
        return samples;
      });
      const input = encodeWav({ sampleRate: 8000, channels }, { bitsPerSample: 32 });
      try {
        await writeFuseFile(fs, "/in.wav", input);
        const errors: Uint8Array[] = [];
        const result = await createSoxCommand().execute({
          command: "sox", cwd: "/", env: {}, fs,
          args: ["-t", "wav", source, "-b", "32", "/out.wav", "equalizer", "100", "0.1q", "48"],
          signal: new AbortController().signal,
          stdin: (async function* () {
            if (source === "-") for (let offset = 0; offset < input.length; offset += 41)
              yield input.subarray(offset, offset + 41);
          })(),
          stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
          stderr: { async write(bytes) { errors.push(bytes.slice()); } }
        });
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        const output = decodePcm(await readFuseFile(fs, "/out.wav"));
        assert.equal(output.sampleRate, 8000);
        assert.equal(output.channels.length, channelCount);
        assert.equal(output.channels[0]!.length, 512);
        assert.equal(output.channels[0]![196]! * 2 ** 31, 2112573813);
        if (channelCount === 2) assert.deepEqual(output.channels[1], new Float64Array(512));
        assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
      } finally {
        await fs.destroy();
      }
    });
  }
}
