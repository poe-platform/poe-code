import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../src/audio-ast.js";

// SoX 14.4.2 biquads.c returns SOX_EFF_NULL for zero-gain peaking EQ,
// even when the unused octave-width alpha overflows near Nyquist.
const samples = Array.from({ length: 17 }, (_, frame) => (-1) ** frame * (1 + frame * 1048573));
const fixtures = [
  { name: "overflowing octave width", sampleRate: 8000, channels: [samples], args: ["3999.2", "0.5o", "0"], expected: [samples] },
  { name: "identity neighbor", sampleRate: 8000, channels: [samples], args: ["3992", "0.5o", "0"], expected: [samples] },
  { name: "wide stereo identity", sampleRate: 48000, channels: [samples, samples.map(sample => -sample)],
    args: ["23952", "8o", "0"], expected: [samples, samples.map(sample => -sample)] },
  // Recorded SoX 14.4.2 PCM32 response; nonzero gain must still apply the EQ.
  { name: "nonzero gain", sampleRate: 8000, channels: [[1, -1, 0, 2, -2, 3, -3, 0]],
    args: ["1000", "1q", "12"], expected: [[1, -1, -1, 2, -2, 3, -3, -2]] },
  ...[
    ["0", "0.5o", "0"], ["3999.2", "0o", "0"], ["3999.2", "-1o", "0"],
    ["3999.2", "bado", "0"], ["3999.2", "0.5o", "0", "extra"]
  ].map(args => ({ name: `invalid arguments ${args.join(" ")}`, sampleRate: 8000, channels: [samples], args, expected: undefined }))
];

for (const fixture of fixtures) {
  for (const source of ["/in.wav", "-"]) {
    test(`bundled SoX equalizer ${fixture.name} from ${source}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = encodeWav({ sampleRate: fixture.sampleRate,
        channels: fixture.channels.map(channel => Float64Array.from(channel, sample => sample / 2 ** 31))
      }, { bitsPerSample: 32 });
      try {
        await writeFuseFile(fs, "/in.wav", input);
        const errors: Uint8Array[] = [];
        const result = await createSoxCommand().execute({
          command: "sox", cwd: "/", env: {}, fs,
          args: ["-D", "-t", "wav", source, "-b", "32", "/out.wav", "equalizer", ...fixture.args],
          signal: new AbortController().signal,
          stdin: (async function* () {
            if (source === "-") for (let offset = 0; offset < input.length; offset += 23)
              yield input.subarray(offset, offset + 23);
          })(),
          stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
          stderr: { async write(bytes) { errors.push(bytes.slice()); } }
        });
        const stderr = Buffer.concat(errors).toString();
        assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
        if (!fixture.expected) {
          assert.notEqual(result.exitCode, 0, stderr);
          assert.ok(stderr.includes("sox FAIL"), stderr);
          await assert.rejects(readFuseFile(fs, "/out.wav"));
          return;
        }
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const output = decodePcm(await readFuseFile(fs, "/out.wav"));
        assert.equal(output.sampleRate, fixture.sampleRate);
        assert.deepEqual(output.channels.map(channel => Array.from(channel, sample => sample * 2 ** 31)), fixture.expected);
      } finally {
        await fs.destroy();
      }
    });
  }
}
