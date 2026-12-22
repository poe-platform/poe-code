import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 PCM16 output: speaker impulses, signed extremes,
// constant frames, and an asymmetric frame. No native process is needed.
const cases = [
  { channels: 6, options: "clev=0.25",
    expected: [16742, 0, 0, 16742, 4186, 4186, 0, 0, 11839, 0, 0, 11839, 32767, 32767, -32768, -32768, 20000, 20000, -20000, -20000, 1, 1, -1, -1, 7099, -6267] },
  { channels: 6, options: "center_mix_level=0:surround_mix_level=0",
    expected: [32767, 0, 0, 32767, 0, 0, 0, 0, 0, 0, 0, 0, 32767, 32767, -32768, -32768, 20000, 20000, -20000, -20000, 1, 1, -1, -1, 5000, -6234] },
  { channels: 6, options: "clev=0.25:slev=0.5:lfe_mix_level=0.25",
    expected: [17006, 0, 0, 17006, 4251, 4251, 3006, 3006, 8502, 0, 0, 8504, 32765, 32767, -32766, -32768, 19999, 20000, -19999, -20000, 1, 1, -1, -1, 5344, -5964] },
  { channels: 8, options: "clev=0.25",
    expected: [12299, 0, 0, 12299, 3075, 3075, 1, 1, 8698, 0, 0, 8698, 8698, 0, 0, 8697, 32767, 32767, -32768, -32768, 20002, 20001, -20002, -20001, 1, 1, -1, -1, 8507, -8224] },
  { channels: 8, options: "center_mix_level=0:surround_mix_level=0",
    expected: [32767, 0, 0, 32767, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 32767, 32767, -32768, -32768, 20000, 20000, -20000, -20000, 1, 1, -1, -1, 5000, -6234] },
  { channels: 8, options: "clev=0.25:slev=0.5:lfe_mix_level=0.25",
    expected: [13503, 0, 0, 13503, 3375, 3375, 2386, 2386, 6751, 0, 0, 6751, 6751, 0, 0, 6751, 32765, 32765, -32766, -32766, 19999, 19999, -19999, -19999, 1, 1, -1, -1, 6799, -7544] }
];

for (const { channels, options, expected } of [
  ...cases,
  { ...cases[0]!, options: "center_mix_level=0.25" },
  { channels: 6, options: "out_chlayout=5.1:clev=0.25:slev=0.5:lfe_mix_level=0.25", expected: undefined }
]) {
  it(`applies aresample ${options} to ${channels}-channel PCM`, async () => {
    const frames = [
      ...Array.from({ length: channels }, (_, active) =>
        Array.from({ length: channels }, (_, channel) => channel === active ? 32767 : 0)),
      ...[32767, -32768, 20000, -20000, 1, -1].map(sample => Array<number>(channels).fill(sample)),
      [5000, -6234, 7468, -8702, 9936, -11170, 12404, -13638].slice(0, channels)
    ];
    const input = Buffer.alloc(frames.length * channels * 2);
    frames.flat().forEach((sample, index) => input.writeInt16LE(sample, index * 2));
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", String(channels),
        "-i", "/in", "-af", `aresample=ochl=stereo:${options}`, "-f", "s16le", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    assert.deepEqual(Array.from({ length: output.length / 2 }, (_, index) => output.readInt16LE(index * 2)),
      expected ?? frames.flat());
  });
}
