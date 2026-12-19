import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg n7.0.2 vf_tile.c fills trailing cells after copying occupied cells.
// At odd boundaries the blank cell owns the shared subsampled chroma sample.
for (const [format, vsub, depth] of [
  ["yuv420p", 2, 8], ["yuv422p", 1, 8],
  ["yuv420p10le", 2, 10], ["yuv420p16le", 2, 16]
] as const) {
  for (const size of [3, 4]) {
    for (const [layout, frames] of [["2x1", 1], ["2x2", 1], ["2x2", 3]] as const) {
      it(`fills trailing ${format} ${layout} cells after ${frames} ${size}x${size} frames`, async () => {
        const sampleBytes = depth === 8 ? 1 : 2;
        const pack = (samples: number[]) => {
          if (sampleBytes === 1) return Buffer.from(samples);
          const bytes = Buffer.alloc(samples.length * 2);
          samples.forEach((sample, index) => bytes.writeUInt16LE(sample, index * 2));
          return bytes;
        };
        // Keep nonzero low bits in high-depth source words.
        const source = [50, 30, 212].map(value => (value << (depth - 8)) + (depth > 8 ? 1 : 0));
        const blank = [16, 128, 128].map(value => Math.round(value * (2 ** depth - 1) / 255));
        const chromaHeight = Math.ceil(size / vsub);
        const frame = source.flatMap((value, plane) =>
          Array<number>(plane === 0 ? size * size : 2 * chromaHeight).fill(value));
        const volume = Volume.fromJSON({ "/in": pack(Array.from({ length: frames }, () => frame).flat()) });
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
            "-video_size", `${size}x${size}`, "-framerate", "4", "-i", "/in",
            "-vf", `tile=${layout}:overlap=0:init_padding=0`, "-fps_mode", "passthrough",
            "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out"],
          cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        } as never, volume);
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const expected = source.flatMap((value, plane) => {
          const width = plane === 0 ? size * 2 : size;
          const height = Math.ceil(size * (layout === "2x1" ? 1 : 2) / (plane === 0 ? 1 : vsub));
          const blankX = plane === 0 ? size : Math.floor(size / 2);
          const blankY = Math.floor(size / (plane === 0 ? 1 : vsub));
          return Array.from({ length: height }, (_, y) => Array.from({ length: width }, (_, x) => {
            const blankRow = layout === "2x2" && y >= blankY;
            const blankColumn = x >= blankX;
            return (frames === 1 ? blankRow || blankColumn : blankRow && blankColumn) ? blank[plane]! : value;
          })).flat();
        });
        assert.deepEqual(volume.readFileSync("/out"), pack(expected));
      });
    }
  }
}
