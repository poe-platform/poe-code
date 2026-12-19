import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";
import { createSoxCommand } from "../../src/commands/sox/index.js";

for (const channelCount of [1, 2]) {
  for (const source of ["/in.wav", "-"]) {
    test(`bundled SoX trims explicit times for ${channelCount} channels from ${source}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const channels = Array.from({ length: channelCount }, (_, channel) =>
        Float64Array.from({ length: 20 }, (_, frame) =>
          (frame % 2 ? -1 : 1) * (1000 + 200 * channel + 37 * frame) / 32768));
      const input = encodeWav({ sampleRate: 8000, channels }, { bitsPerSample: 16 });
      try {
        await writeFuseFile(fs, "/in.wav", input);
        // SoX 14.4.2 effects_i.c: `t` is seconds, `s` is samples.
        // trim.c alternates start/end positions, relative to the previous one.
        for (const { effects, indices } of [
          { effects: ["trim", "0.0005t", "0.0005t"], indices: [4, 5, 6, 7] },
          { effects: ["trim", "0:00:00.0005", "0:00:00.0005"], indices: [4, 5, 6, 7] },
          { effects: ["trim", "4s", "4s"], indices: [4, 5, 6, 7] },
          { effects: ["trim", "=0.0005t", "+0.0005t"], indices: [4, 5, 6, 7] },
          { effects: ["trim", "-0.001t", "-0.00025t"], indices: [12, 13, 14, 15, 16, 17] },
          { effects: ["trim", "0.00025t", "0.00025t", "0.0005t", "0.00025t"], indices: [2, 3, 8, 9] },
          { effects: ["trim", "0.0005t", "0.0005t", "reverse"], indices: [7, 6, 5, 4] },
          { effects: ["reverse", "trim", "0.0005t", "0.0005t"], indices: [15, 14, 13, 12] }
        ]) {
          const errors: Uint8Array[] = [];
          const result = await createSoxCommand({ limits: {
            maxInputBytes: 4096, maxOutputBytes: 4096, maxOperations: 256, timeoutMs: 5000
          } }).execute({
            command: "sox",
            args: ["-t", "wav", source, "-b", "32", "-e", "signed-integer", "/out.wav", ...effects],
            cwd: "/", env: {}, fs, signal: AbortSignal.timeout(5000),
            stdin: (async function* () {
              if (source === "-") {
                for (let offset = 0; offset < input.length; offset += 29)
                  yield input.subarray(offset, offset + 29);
              }
            })(),
            stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
            stderr: { async write(bytes) { errors.push(bytes.slice()); } }
          });
          const stderr = Buffer.concat(errors).toString();
          assert.equal(result.exitCode, 0, `${effects.join(" ")}: ${stderr}`);
          assert.equal(stderr, "");
          const actual = decodePcm(await readFuseFile(fs, "/out.wav"));
          assert.equal(actual.sampleRate, 8000);
          assert.deepEqual(actual.channels, channels.map(channel =>
            Float64Array.from(indices, index => channel[index]!)), effects.join(" "));
        }
        assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
      } finally {
        await fs.destroy();
      }
    });
  }
}
