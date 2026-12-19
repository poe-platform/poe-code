import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../src/audio-ast.js";

// SoX 14.4.2 trim.c starts with copying=false: no positions produces no frames.
const cases = [
  { args: ["trim"], indices: [] },
  { args: ["trim", "0"], indices: Array.from({ length: 20 }, (_, i) => i) },
  { args: ["reverse", "trim"], indices: [] },
  { args: ["trim", "reverse"], indices: [] },
  { args: ["reverse", "trim", "2s", "3s"], indices: [17, 16, 15] },
  { args: ["trim", "2s", "3s", "reverse"], indices: [4, 3, 2] },
  { args: ["trim", "2s", "3s", "=10s", "2s"], indices: [2, 3, 4, 10, 11] }
];

for (const channelCount of [1, 2]) {
  for (const source of ["/in.wav", "-"]) {
    test(`bundled SoX handles empty trim and adjacent positions: ${channelCount} channels from ${source}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        const channels = Array.from({ length: channelCount }, (_, channel) =>
          Float64Array.from({ length: 20 }, (_, frame) =>
            (frame % 2 ? -1 : 1) * (1000 + 200 * channel + 37 * frame) / 32768));
        const input = encodeWav({ sampleRate: 8000, channels }, { bitsPerSample: 16 });
        await writeFuseFile(fs, "/in.wav", input);
        for (const { args, indices } of cases) {
          const errors: Uint8Array[] = [];
          const result = await createSoxCommand({ limits: {
            maxInputBytes: 4096, maxOutputBytes: 4096, maxOperations: 1000, timeoutMs: 5000
          } }).execute({
            command: "sox",
            args: ["-t", "wav", source, "-b", "32", "-e", "signed-integer", "/out.wav", ...args],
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
          assert.equal(result.exitCode, 0, `${args.join(" ")}: ${stderr}`);
          assert.equal(stderr, "");
          const output = await readFuseFile(fs, "/out.wav");
          const actual = decodePcm(output);
          assert.equal(actual.sampleRate, 8000);
          assert.deepEqual(actual.channels, channels.map(channel =>
            Float64Array.from(indices, index => channel[index]!)), args.join(" "));
          const data = Buffer.from(output);
          const start = data.indexOf("data") + 8;
          assert.equal(data.readUInt32LE(start - 4), indices.length * channelCount * 4);
          for (const [frame, index] of indices.entries()) {
            for (let channel = 0; channel < channelCount; channel++)
              assert.equal(data.readInt32LE(start + (frame * channelCount + channel) * 4),
                channels[channel]![index]! * 2147483648);
          }
        }
        assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
      } finally {
        await fs.destroy();
      }
    });
  }
}
