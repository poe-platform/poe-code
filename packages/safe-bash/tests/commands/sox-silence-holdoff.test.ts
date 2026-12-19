import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createSoxCommand } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

// Recorded source-frame ranges from SoX 14.4.2 silence.c COPY/COPY_FLUSH/drain.
// -l retains holdoff across sound and flushes it at intermediate periods and EOF,
// even when those samples were already copied. Stereo compares before RMS updates.
const fixtures: {
  name: string;
  segments: [number, number][];
  below: number;
  outputs: { channels: number; trimmed: [number, number][]; retained: [number, number][] }[];
}[] = [
  { name: "short tail drains duplicate silence", segments: [[32, 8192], [22, 0]], below: 1,
    outputs: [
      { channels: 1, trimmed: [[0, 54]], retained: [[0, 54], [51, 54]] },
      { channels: 2, trimmed: [[0, 54]], retained: [[0, 54], [52, 54]] }
    ] },
  { name: "intermediate period flushes duplicate silence", segments: [[32, 8192], [64, 0]], below: 2,
    outputs: [
      { channels: 1, trimmed: [[0, 59]], retained: [[0, 59], [51, 67]] },
      { channels: 2, trimmed: [[0, 60]], retained: [[0, 60], [52, 68]] }
    ] },
  { name: "sound preserves partial holdoff", segments: [[32, 8192], [24, 0], [32, -8192], [32, 0]], below: 1,
    outputs: [
      { channels: 1, trimmed: [[0, 107]], retained: [[0, 110]] },
      { channels: 2, trimmed: [[0, 108]], retained: [[0, 112]] }
    ] },
  { name: "negative periods restart trimming", below: -1,
    segments: [[8, 0], [32, 8192], [40, 0], [32, -8192], [40, 0], [32, 8192], [16, 0]],
    outputs: [
      { channels: 1, trimmed: [[8, 59], [80, 131], [152, 200]], retained: [[8, 67], [80, 139], [152, 200]] },
      { channels: 2, trimmed: [[8, 60], [80, 132], [152, 200]], retained: [[8, 68], [80, 140], [152, 200]] }
    ] }
];

for (const fixture of fixtures) {
  for (const output of fixture.outputs) {
    test(`bundled SoX silence: ${fixture.name}, ${output.channels} channels`, async () => {
      const fs = createMemoryFuseFileSystem();
      const samples = fixture.segments.flatMap(([count, level]) => Array<number>(count).fill(level));
      const channels = Array.from({ length: output.channels }, (_, channel) =>
        Float64Array.from(samples, sample => sample === 0 ? 0 : sample / 32768 * (channel ? -0.5 : 1)));
      const input = encodeWav({ sampleRate: 1000, channels }, { bitsPerSample: 16 });
      try {
        await writeFuseFile(fs, "/in.wav", input);
        for (const leave of [false, true]) {
          for (const source of ["/in.wav", "-"]) {
            const errors: Uint8Array[] = [];
            const result = await createSoxCommand().execute({
              command: "sox", cwd: "/", env: {}, fs,
              args: ["-t", "wav", source, "-b", "32", "/out.wav", "silence", ...(leave ? ["-l"] : []),
                "1", "3s", "1%", String(fixture.below), "8s", "1%"],
              signal: AbortSignal.timeout(5000),
              stdin: (async function* () {
                if (source === "-") for (let offset = 0; offset < input.length; offset += 29)
                  yield input.subarray(offset, offset + 29);
              })(),
              stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
              stderr: { async write(bytes) { errors.push(bytes.slice()); } }
            });
            const context = `leave=${leave}, source=${source}`;
            const stderr = Buffer.concat(errors).toString();
            assert.equal(result.exitCode, 0, `${context}: ${stderr}`);
            assert.equal(stderr, "", context);
            const ranges = leave ? output.retained : output.trimmed;
            const expected = channels.map(channel => Float64Array.from(
              ranges.flatMap(([start, end]) => Array.from(channel.subarray(start, end)))));
            const actual = decodePcm(await readFuseFile(fs, "/out.wav"));
            assert.deepEqual(actual, { sampleRate: 1000, channels: expected }, context);
          }
        }
        assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
      } finally {
        await fs.destroy();
      }
    });
  }
}
