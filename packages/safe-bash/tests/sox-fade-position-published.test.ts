import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../src/audio-ast.js";

// SoX 14.4.2 fade.c resolves stop positions with lsx_parseposition's '=' anchor.
// Each position below selects the first 12 of 16 frames with no fade applied.
for (const channelCount of [1, 2]) {
  for (const source of ["/in.wav", "-"]) {
    test(`bundled SoX resolves fade stop positions for ${channelCount} channels from ${source}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        const channels = Array.from({ length: channelCount }, (_, channel) =>
          Float64Array.from({ length: 16 }, (_, frame) =>
            (frame % 2 ? -1 : 1) * (1001 + 199 * channel + 71 * frame) / 32768));
        const input = encodeWav({ sampleRate: 8000, channels }, { bitsPerSample: 16 });
        await writeFuseFile(fs, "/in.wav", input);
        for (const stop of ["-4s", "=12s", "12s", "-0.0005", "=0.0015", "0.0015"]) {
          const errors: Uint8Array[] = [];
          const result = await createSoxCommand().execute({
            command: "sox",
            args: ["-t", "wav", source, "-b", "32", "-e", "signed-integer", "/out.wav",
              "fade", "q", "0", stop, "0"],
            cwd: "/", env: {}, fs, signal: AbortSignal.timeout(5000),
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
          assert.equal(result.exitCode, 0, `${stop}: ${stderr}`);
          assert.equal(stderr, "", stop);
          const output = decodePcm(await readFuseFile(fs, "/out.wav"));
          assert.equal(output.sampleRate, 8000, stop);
          assert.deepEqual(output.channels, channels.map(channel => channel.slice(0, 12)), stop);
        }
        assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
      } finally {
        await fs.destroy();
      }
    });
  }
}
