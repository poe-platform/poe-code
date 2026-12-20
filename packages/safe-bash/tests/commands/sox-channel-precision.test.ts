import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";
import { createSoxCommand } from "../../src/commands/sox/index.js";

// SoX 14.4.2 remix.c flow() uses SOX_ROUND_CLIP_COUNT (sox.h):
// signed half samples round away from zero at each channel/remix boundary.
const samples = [-1, 1, -3, 3, -2, 2, 0];
const silence = samples.map(() => 0);
const mono = [-1, 1, -2, 2, -1, 1, 0];

for (const source of ["/in.wav", "-"]) {
  test(`bundled SoX preserves signed PCM32 channel boundaries from ${source}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const { channels, args, expected } of [
        { channels: [samples, silence], args: ["/out.wav", "channels", "1"], expected: [mono] },
        { channels: [samples, silence], args: ["-c", "1", "/out.wav"], expected: [mono] },
        { channels: [samples, silence], args: ["/out.wav", "channels", "1", "remix", "1v2"],
          expected: [[-2, 2, -4, 4, -2, 2, 0]] },
        { channels: [samples, silence], args: ["/out.wav", "channels", "2"], expected: [samples, silence] },
        { channels: [samples, silence], args: ["-c", "2", "/out.wav"], expected: [samples, silence] },
        { channels: [samples], args: ["/out.wav", "channels", "2"], expected: [samples, samples] },
        { channels: [samples], args: ["-c", "2", "/out.wav"], expected: [samples, samples] },
        // Quarter samples exercise both sides of the half-sample threshold.
        { channels: [[-1, 1, -2, 2, -3, 3]], args: ["/out.wav", "remix", "1v0.25"],
          expected: [[0, 0, -1, 1, -1, 1]] },
        { channels: [[4, 8, 12], [-11, -23, -35]],
          args: ["/out.wav", "remix", "2v0.25", "remix", "1v4"],
          expected: [[-12, -24, -36]] },
        { channels: [[65, -65, 128, -2], [65, -65, 128, -2]],
          args: ["/out.wav", "remix", "1v0.5", "2v0.5"],
          expected: [[33, -33, 64, -1], [33, -33, 64, -1]] },
        { channels: [[1, -3, 5]], args: ["/out.wav", "remix", "1v0.5", "remix", "1v2"],
          expected: [[2, -4, 6]] },
        { channels: [[1, -3, 5]],
          args: ["/out.wav", "remix", "1v0.5", "reverse", "trim", "0", "2s", "pad", "1s", "remix", "1v2"],
          expected: [[0, 6, -4]] }
      ]) {
        const input = encodeWav({
          sampleRate: 8000,
          channels: channels.map(channel => Float64Array.from(channel, sample => sample / 2 ** 31))
        }, { bitsPerSample: 32 });
        await writeFuseFile(fs, "/in.wav", input);
        const errors: Uint8Array[] = [];
        const result = await createSoxCommand({ limits: {
          maxInputBytes: 4096, maxOutputBytes: 4096, maxOperations: 256, timeoutMs: 5000
        } }).execute({
          command: "sox",
          args: ["-t", "wav", source, "-b", "32", "-e", "signed-integer", ...args],
          cwd: "/", env: {}, fs, signal: AbortSignal.timeout(5000),
          stdin: (async function* () {
            if (source === "-") {
              for (let offset = 0; offset < input.length; offset += 23)
                yield input.subarray(offset, offset + 23);
            }
          })(),
          stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
          stderr: { async write(bytes) { errors.push(bytes.slice()); } }
        });
        const stderr = Buffer.concat(errors).toString();
        assert.equal(result.exitCode, 0, `${args.join(" ")}: ${stderr}`);
        assert.equal(stderr, "");
        const actual = decodePcm(await readFuseFile(fs, "/out.wav"));
        assert.equal(actual.sampleRate, 8000);
        assert.deepEqual(actual.channels.map(channel => Array.from(channel, sample => sample * 2 ** 31)),
          expected, args.join(" "));
        assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
      }
    } finally {
      await fs.destroy();
    }
  });
}
