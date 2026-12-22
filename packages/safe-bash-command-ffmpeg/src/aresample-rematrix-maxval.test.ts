import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";

// Recorded FFmpeg 7.0.2 PCM16 output, including coefficient rounding and clipping.
const cases = [
  [1, "stereo", "rematrix_maxval=0.5", [16384, 16384, 16384, 16384, -16384, -16384, 10000, 10000, -10000, -10000, 1, 1, 0, 0, 2500, 2500]],
  [2, "mono", "rematrix_maxval=0.5", [8192, 8192, 16384, -16384, 10000, -10000, 1, 0, -308]],
  [2, "mono", "rematrix_maxval=0", [16384, 16384, 32767, -32768, 20000, -20000, 1, -1, -617]],
  [2, "stereo", "rematrix_maxval=0.5", [32767, 0, 0, 32767, 32767, 32767, -32768, -32768, 20000, 20000, -20000, -20000, 1, 1, -1, -1, 5000, -6234]],
  [2, "stereo", "rematrix_maxval=2", [32767, 0, 0, 32767, 32767, 32767, -32768, -32768, 20000, 20000, -20000, -20000, 1, 1, -1, -1, 5000, -6234]],
  [2, "mono", "rematrix_maxval=2", [23169, 23170, 32767, -32768, 28284, -28284, 1, -1, -873]],
  [2, "mono", "rematrix_maxval=2:rematrix_volume=0.5", [11585, 11585, 23169, -23170, 14142, -14142, 1, -1, -436]],
  [3, "stereo", "rematrix_maxval=0.5", [16384, 0, 0, 16384, 0, 0, 16384, 16384, -16384, -16384, 10000, 10000, -10000, -10000, 1, 1, 0, 0, 2500, -3117]],
  [3, "stereo", "rematrix_maxval=2:rematrix_volume=0.5", [16384, 0, 0, 16384, 0, 0, 16384, 16384, -16384, -16384, 10000, 10000, -10000, -10000, 1, 1, 0, 0, 2500, -3117]],
  [6, "stereo", "rematrix_maxval=0.5", [6786, 0, 0, 6786, 4800, 4800, 1, 1, 4799, 0, 0, 4800, 16385, 16386, -16386, -16387, 10001, 10002, -10001, -10002, 1, 1, -1, -1, 3584, -1834]],
  [6, "stereo", "rematrix_maxval=2", [27145, 0, 0, 27145, 19194, 19194, 0, 0, 19193, 0, 0, 19193, 32767, 32767, -32768, -32768, 32767, 32767, -32768, -32768, 2, 2, -2, -2, 14337, -7333]],
  [6, "stereo", "rematrix_maxval=2:rematrix_volume=0.5", [13573, 0, 0, 13573, 9597, 9597, 0, 0, 9598, 0, 0, 9598, 32767, 32767, -32768, -32768, 20000, 20000, -20000, -20000, 1, 1, -1, -1, 7169, -3667]],
  [8, "stereo", "rematrix_maxval=0.5", [5249, 0, 0, 5249, 3712, 3712, 0, 0, 3711, 0, 0, 3711, 3712, 0, 0, 3710, 16384, 16382, -16384, -16382, 10000, 9999, -10000, -9999, 1, 0, 0, 0, 4177, -2962]],
  [8, "stereo", "rematrix_maxval=2", [20995, 0, 0, 20995, 14847, 14847, 1, 1, 14847, 0, 0, 14847, 14846, 0, 0, 14847, 32767, -32768, 32767, 32767, 32767, 32767, -32768, -32768, 2, 2, -2, -2, 16709, -11851]],
  [8, "stereo", "rematrix_maxval=2:rematrix_volume=0.5", [10498, 0, 0, 10498, 7424, 7424, 0, 0, 7423, 0, 0, 7423, 7423, 0, 0, 7423, 32767, 32767, -32768, -32768, 20000, 20000, -20000, -20000, 1, 1, -1, -1, 8355, -5925]],
] as const;

for (const [channels, layout, options, expected] of cases) {
  it(`normalizes ${channels} channels to ${layout} with ${options}`, async () => {
    const frames = [
      ...Array.from({ length: channels }, (_, channel) =>
        Array.from({ length: channels }, (_, input) => input === channel ? 32767 : 0)),
      ...[32767, -32768, 20000, -20000, 1, -1].map(sample => Array<number>(channels).fill(sample)),
      Array.from({ length: channels }, (_, channel) => (5000 + channel * 1234) * (channel % 2 ? -1 : 1))
    ];
    const input = Buffer.alloc(frames.length * channels * 2);
    frames.flat().forEach((sample, i) => input.writeInt16LE(sample, i * 2));
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", String(channels),
        "-i", "/in", "-af", `aresample=ochl=${layout}:${options}`, "-f", "s16le", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    const pcm = volume.readFileSync("/out") as Buffer;
    assert.deepEqual(Array.from({ length: pcm.length / 2 }, (_, i) => pcm.readInt16LE(i * 2)), expected);
  });
}
