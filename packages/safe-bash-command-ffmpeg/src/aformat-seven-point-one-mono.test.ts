import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const frames = [
  ...Array.from({ length: 8 }, (_, speaker) => Array.from({ length: 8 }, (_, channel) => channel === speaker ? 32767 : 0)),
  ...[32767, -32768, 20000, -20000, 1, -1].map(sample => Array<number>(8).fill(sample)),
  [5000, -6234, 7468, -8702, 9936, -11170, 12404, -13638]
];

// Recorded FFmpeg 7.0.2 PCM16 output, including Q15 rounding and overflow.
for (const [filter, expected] of [
  ["aformat=channel_layouts=mono", [5249, 5249, 7423, 0, 3712, 3712, 3712, 3712, -32768, 32767, 20001, -20001, 1, -1, 1214]],
  ["aresample=ochl=mono", [5249, 5249, 7423, 0, 3712, 3712, 3712, 3712, -32768, 32767, 20001, -20001, 1, -1, 1214]],
  ["aresample=ochl=mono:rematrix_volume=0.5", [2625, 2625, 3712, 0, 1856, 1856, 1856, 1856, 16385, -16386, 10001, -10001, 1, -1, 607]],
  ["aresample=ochl=mono:rematrix_volume=2", [10498, 10498, 14847, 0, 7423, 7423, 7423, 7423, -3, 1, -25537, 25537, 2, -2, 2429]],
  ["aresample=ochl=mono:rematrix_volume=-1", [23169, 23169, 32767, 0, 16384, 16384, 16384, 16384, 13568, -13572, 22748, -22748, 4, -4, 5361]],
  ["aresample=ochl=mono:rematrix_maxval=0.5", [2625, 2625, 3712, 0, 1856, 1856, 1856, 1856, 16385, -16386, 10001, -10001, 1, -1, 607]],
  ["aresample=ochl=mono:rematrix_maxval=2", [10498, 10498, 14847, 0, 7423, 7423, 7423, 7423, -3, 1, -25537, 25537, 2, -2, 2429]],
  ["aresample=ochl=mono:rematrix_maxval=2:rematrix_volume=0.5", [5249, 5249, 7423, 0, 3712, 3712, 3712, 3712, -32768, 32767, 20001, -20001, 1, -1, 1214]],
  ["aresample=ochl=mono:lfe_mix_level=0.5", [4715, 4715, 6668, 3334, 3334, 3334, 3334, 3334, 32767, -32768, 20000, -20000, 1, -1, 206]],
  ["aresample=ochl=mono:lfe_mix_level=1:rematrix_volume=2", [8559, 8559, 12104, 12104, 6052, 6052, 6052, 6052, -4, 2, -25537, 25537, 2, -2, -1234]],
  ["aresample=ochl=mono:clev=0.25", [6150, 6150, 3075, 0, 4348, 4348, 4348, 4348, 32766, -32767, 19999, -19999, 1, -1, 142]],
  ["aresample=ochl=mono:slev=0.25", [7423, 7423, 10498, 0, 1856, 1856, 1856, 1856, 32767, -32768, 20000, -20000, 1, -1, 1973]],
  ["aresample=ochl=mono:center_mix_level=0:surround_mix_level=0", [16384, 16384, 0, 0, 0, 0, 0, 0, 32767, -32768, 20000, -20000, 1, -1, -617]],
  ["aresample=ochl=mono:clev=0.25:slev=0.5:lfe_mix_level=0.25", [6751, 6751, 3376, 2387, 3376, 3376, 3376, 3376, -32768, 32767, 20001, -20001, 1, -1, -373]],
] as const) {
  for (const repeats of filter === "aformat=channel_layouts=mono" ? [1, 274] : [1]) {
    it(`downmixes ${frames.length * repeats} 7.1 PCM16 frames with ${filter}`, async () => {
      const input = Buffer.alloc(frames.length * repeats * 16);
      for (let repeat = 0; repeat < repeats; repeat++) {
        frames.flat().forEach((sample, index) => input.writeInt16LE(sample, repeat * frames.length * 16 + index * 2));
      }
      const volume = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "8", "-i", "/in",
          "-af", filter, "-f", "s16le", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      const output = volume.readFileSync("/out") as Buffer;
      assert.equal(output.length, expected.length * repeats * 2);
      for (let repeat = 0; repeat < repeats; repeat++) {
        assert.deepEqual(expected.map((_, index) => output.readInt16LE((repeat * expected.length + index) * 2)), expected);
      }
      assert.deepEqual(volume.readFileSync("/in"), input);
    });
  }
}
