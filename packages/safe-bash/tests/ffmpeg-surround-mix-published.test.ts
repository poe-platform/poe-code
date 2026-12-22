import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 PCM16 output: speaker impulses, signed full-scale and
// quiet frames, and unequal speakers expose normalization and Q15 rounding.
const cases = [
  { channels: 6, options: "slev=0.25",
    expected: [16742, 0, 0, 16742, 11839, 11839, 0, 0, 4187, 0, 0, 4186, 32767, 32767, -32768, -32768, 20001, 20000, -20001, -20000, 1, 1, -1, -1, 6523, -1914] },
  { channels: 6, options: "center_mix_level=0:surround_mix_level=0",
    expected: [32767, 0, 0, 32767, 0, 0, 0, 0, 0, 0, 0, 0, 32767, 32767, -32768, -32768, 20000, 20000, -20000, -20000, 1, 1, -1, -1, 5000, -6234] },
  { channels: 6, options: "clev=0.25:slev=0.5:lfe_mix_level=0.25",
    expected: [17006, 0, 0, 17006, 4251, 4251, 3006, 3006, 8502, 0, 0, 8504, 32765, 32767, -32766, -32768, 19999, 20000, -19999, -20000, 1, 1, -1, -1, 5344, -5964] },
  { channels: 8, options: "slev=0.25",
    expected: [14847, 0, 0, 14847, 10497, 10497, -1, -1, 3712, 0, 0, 3711, 3711, 0, 0, 3711, 32765, 32764, -32766, -32765, 19999, 19998, -19999, -19998, 1, 1, -1, -1, 7188, -3242] },
  { channels: 8, options: "center_mix_level=0:surround_mix_level=0",
    expected: [32767, 0, 0, 32767, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 32767, 32767, -32768, -32768, 20000, 20000, -20000, -20000, 1, 1, -1, -1, 5000, -6234] },
  { channels: 8, options: "clev=0.25:slev=0.5:lfe_mix_level=0.25",
    expected: [13503, 0, 0, 13503, 3375, 3375, 2386, 2386, 6751, 0, 0, 6751, 6751, 0, 0, 6751, 32765, 32765, -32766, -32766, 19999, 19999, -19999, -19999, 1, 1, -1, -1, 6799, -7544] }
];

for (const { channels, options, expected, layout } of [
  ...cases.map(test => ({ ...test, layout: "stereo" })),
  { ...cases[0]!, layout: "stereo", options: "surround_mix_level=0.25" },
  { channels: 6, layout: "5.1", options: "clev=0.25:slev=0.5:lfe_mix_level=0.25", expected: undefined }
]) {
  it(`remixes ${channels} channels to ${layout} with ${options}`, async t => {
    const frames = [
      ...Array.from({ length: channels }, (_, active) =>
        Array.from({ length: channels }, (_, channel) => channel === active ? 32767 : 0)),
      ...[32767, -32768, 20000, -20000, 1, -1].map(value => Array<number>(channels).fill(value)),
      Array.from({ length: channels }, (_, channel) => (5000 + channel * 1234) * (channel % 2 ? -1 : 1))
    ];
    const input = Buffer.alloc(frames.length * channels * 2);
    frames.flat().forEach((sample, index) => input.writeInt16LE(sample, index * 2));
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs,
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", String(channels),
        "-i", "/in", "-af", `aresample=ochl=${layout}:${options}`, "-f", "s16le", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(Array.from({ length: output.length / 2 }, (_, index) => output.readInt16LE(index * 2)), expected ?? frames.flat());
  });
}
