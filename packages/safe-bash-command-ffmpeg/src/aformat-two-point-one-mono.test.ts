import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const frames = [
  [32767, 0, 0], [0, 32767, 0], [0, 0, 32767],
  [32767, 32767, 32767], [-32768, -32768, -32768],
  [20000, 20000, 20000], [-20000, -20000, -20000],
  [1, 1, 1], [-1, -1, -1], [5000, -6234, 7468]
];

// Complete native FFmpeg 7.0.2 PCM16 outputs: isolated speakers, signed ties,
// clipping, and the generic three-input mixer's integer overflow.
for (const [filter, expected] of [
  ["aformat=channel_layouts=mono", [16384, 16384, 0, 32767, -32768, 20000, -20000, 1, -1, -617]],
  ["aresample=ochl=mono", [16384, 16384, 0, 32767, -32768, 20000, -20000, 1, -1, -617]],
  ["aresample=ochl=mono:rematrix_volume=0.5", [8192, 8192, 0, 16384, -16384, 10000, -10000, 1, 0, -308]],
  ["aresample=ochl=mono:rematrix_volume=2", [32767, 32767, 0, 32767, -32768, 32767, -32768, 2, -2, -1234]],
  ["aresample=ochl=mono:rematrix_volume=-1", [23169, 23170, 0, 32767, -32768, 28284, -28284, 1, -1, -873]],
  ["aresample=ochl=mono:rematrix_maxval=0.5", [8192, 8192, 0, 16384, -16384, 10000, -10000, 1, 0, -308]],
  ["aresample=ochl=mono:rematrix_maxval=2", [23169, 23170, 0, 32767, -32768, 28284, -28284, 1, -1, -873]],
  ["aresample=ochl=mono:rematrix_maxval=2:rematrix_volume=0.5", [11585, 11585, 0, 23169, -23170, 14142, -14142, 1, -1, -436]],
  ["aresample=ochl=mono:lfe_mix_level=0.5", [12104, 12104, 8559, 32766, -32767, 19999, -19999, 1, -1, 1495]],
  ["aresample=ochl=mono:lfe_mix_level=1:rematrix_volume=2", [19194, 19194, 27145, -2, 0, -25536, 25536, 2, -2, 5464]],
  ["aresample=out_chlayout=mono", [16384, 16384, 0, 32767, -32768, 20000, -20000, 1, -1, -617]],
  ["aformat=channel_layouts=2.1", frames.flat()],
  ["aresample=ochl=2.1", frames.flat()],
] as const) {
  it(`downmixes 2.1 PCM16 with ${filter}`, async () => {
    const input = Buffer.alloc(frames.length * 6);
    frames.flat().forEach((sample, index) => input.writeInt16LE(sample, index * 2));
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "3", "-i", "/in",
        "-af", filter, "-f", "s16le", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.length, expected.length * 2);
    assert.deepEqual(expected.map((_, index) => output.readInt16LE(index * 2)), expected);
    assert.deepEqual(volume.readFileSync("/in"), input);
  });
}
