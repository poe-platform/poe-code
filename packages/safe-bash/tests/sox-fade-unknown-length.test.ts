import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../src/audio-ast.js";

// SoX 14.4.2 silence.c declares unknown output length even for silence 0.
// fade.c needs a known length for stop 0, but not for fade-in or a positive stop.
for (const channelCount of [1, 2]) {
  for (const quiet of [false, true]) {
    test(`bundled SoX preserves unknown length after silence: ${channelCount} channels, quiet=${quiet}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        const samples = Array.from({ length: channelCount }, (_, channel) =>
          Array.from({ length: 16 }, (_, frame) =>
            (frame % 2 ? -1 : 1) * (channel ? -1 : 1) *
            (quiet ? (2 * frame + 1) * (channel + 1) : 2 ** (30 - channel))));
        const input = encodeWav({
          sampleRate: 8000,
          channels: samples.map(channel => Float64Array.from(channel, sample => sample / 2 ** 31))
        }, { bitsPerSample: 32 });
        await writeFuseFile(fs, "/in.wav", input);
        const cases = [
          { effects: ["silence", "0", "fade", "t", "4s", "0", "4s"], exitCode: 2, fadeIn: true, fadeOut: true },
          { effects: ["silence", "0"], exitCode: 0, fadeIn: false, fadeOut: false },
          { effects: ["silence", "0", "fade", "t", "4s"], exitCode: 0, fadeIn: true, fadeOut: false },
          { effects: ["silence", "0", "fade", "t", "4s", "16s", "4s"], exitCode: 0, fadeIn: true, fadeOut: true },
          { effects: ["fade", "t", "4s", "0", "4s"], exitCode: 0, fadeIn: true, fadeOut: true }
        ];
        for (const [index, { effects, exitCode, fadeIn, fadeOut }] of cases.entries()) {
          const destination = `/out${index}.wav`;
          const errors: Uint8Array[] = [];
          const result = await createSoxCommand().execute({
            command: "sox", args: ["-D", "/in.wav", "-b", "32", destination, ...effects],
            cwd: "/", env: {}, fs, signal: AbortSignal.timeout(5000),
            stdin: (async function* () {})(),
            stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
            stderr: { async write(bytes) { errors.push(bytes.slice()); } }
          });
          const stderr = Buffer.concat(errors).toString();
          const label = effects.join(" ");
          assert.equal(result.exitCode, exitCode, `${label}: ${stderr}`);
          if (exitCode) {
            assert.equal(stderr, "sox FAIL fade: cannot fade out: audio length is neither known nor given\n");
            await assert.rejects(readFuseFile(fs, destination), { code: "ENOENT" });
          } else {
            assert.equal(stderr, "", label);
            const output = decodePcm(await readFuseFile(fs, destination));
            assert.equal(output.sampleRate, 8000);
            assert.deepEqual(output.channels.map(channel => Array.from(channel, sample => sample * 2 ** 31)),
              samples.map(channel => channel.map((sample, frame) => {
                const factor = fadeIn && frame < 4 ? frame / 4
                  : fadeOut && frame > 12 ? (16 - frame) / 4 : 1;
                return Math.trunc(sample * factor) || 0;
              })), label);
          }
        }
        assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
      } finally {
        await fs.destroy();
      }
    });
  }
}
