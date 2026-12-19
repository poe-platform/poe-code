import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../src/audio-ast.js";

for (const channelCount of [1, 2]) {
  for (const source of ["/in.wav", "-"]) {
    test(`bundled SoX accepts empty pad for ${channelCount} channels from ${source}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const channels = Array.from({ length: channelCount }, (_, channel) =>
        Float64Array.from({ length: 16 }, (_, frame) =>
          (frame % 2 ? -1 : 1) * (1001 + 199 * channel + 71 * frame) / 32768));
      const input = encodeWav({ sampleRate: 8000, channels }, { bitsPerSample: 16 });
      try {
        await writeFuseFile(fs, "/in.wav", input);
        // SoX 14.4.2 pad.c accepts zero durations; `s` durations count samples.
        for (const { durations, before, after } of [
          { durations: [], before: 0, after: 0 },
          { durations: ["2s"], before: 2, after: 0 },
          { durations: ["2s", "3s"], before: 2, after: 3 }
        ]) {
          const errors: Uint8Array[] = [];
          const result = await createSoxCommand().execute({
            command: "sox",
            args: ["-t", "wav", source, "-b", "32", "-e", "signed-integer", "/out.wav", "pad", ...durations],
            cwd: "/", env: {}, fs, signal: new AbortController().signal,
            stdin: (async function* () {
              if (source === "-") {
                for (let offset = 0; offset < input.length; offset += 31)
                  yield input.subarray(offset, offset + 31);
              }
            })(),
            stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
            stderr: { async write(bytes) { errors.push(bytes.slice()); } }
          });
          const stderr = Buffer.concat(errors).toString();
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, "");
          const actual = decodePcm(await readFuseFile(fs, "/out.wav"));
          assert.equal(actual.sampleRate, 8000);
          assert.deepEqual(actual.channels, channels.map(channel => {
            const padded = new Float64Array(before + channel.length + after);
            padded.set(channel, before);
            return padded;
          }));
        }
        assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
      } finally {
        await fs.destroy();
      }
    });
  }
}
