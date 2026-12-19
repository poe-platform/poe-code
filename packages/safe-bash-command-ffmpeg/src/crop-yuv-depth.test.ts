import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume, observeFiles } from "./test-filesystem.test.js";

// Plane rectangles follow FFmpeg n7.0.2 vf_crop.c: align dimensions and
// positions unless exact=1, floor chroma positions, and keep alpha full-sized.
for (const [format, depth, hsub, vsub, count] of [
  ["yuv420p10le", 10, 2, 2, 3], ["yuv420p16le", 16, 2, 2, 3],
  ["yuv444p10le", 10, 1, 1, 3], ["yuv444p16le", 16, 1, 1, 3],
  ["yuva420p", 8, 2, 2, 4], ["yuva444p", 8, 1, 1, 4],
  ["yuv420p", 8, 2, 2, 3], ["yuv422p", 8, 2, 1, 3], ["yuv444p", 8, 1, 1, 3]
] as const) {
  for (const [width, height] of [[8, 6], [7, 5]] as const) {
    const step = depth === 8 ? 1 : 2;
    const frames = Array.from({ length: 3 }, (_, frame) =>
      Array.from({ length: count }, (_, plane) => {
        const chroma = plane === 1 || plane === 2;
        const planeWidth = Math.ceil(width / (chroma ? hsub : 1));
        const planeHeight = Math.ceil(height / (chroma ? vsub : 1));
        return Array.from({ length: planeHeight }, (_, y) =>
          Array.from({ length: planeWidth }, (_, x) => {
            const value = ((y * planeWidth + x) * (depth === 16 ? 3179 : 79) + plane * 197 + frame * 43) % 2 ** depth;
            return step === 1 ? Buffer.from([value]) : Buffer.from([value & 255, value >> 8]);
          }));
      }));
    const input = Buffer.concat(frames.flat(3));
    for (const [filter, outWidth, outHeight, left, top] of [
      ["null", width, height, 0, 0],
      ["crop=4:2:2:2", 4, 2, 2, 2],
      ["crop=3:3:1:1", hsub === 2 ? 2 : 3, vsub === 2 ? 2 : 3, hsub === 2 ? 0 : 1, vsub === 2 ? 0 : 1],
      ["crop=3:3:1:1:exact=1", 3, 3, 1, 1],
      ["crop=3:3:2:2:exact=1", 3, 3, 2, 2],
      ["crop=4:2:100:100", 4, 2, width === 8 ? 4 : hsub === 2 ? 2 : 3, height === 6 ? 4 : vsub === 2 ? 2 : 3],
      ["crop=4:2:-100:-100", 4, 2, 0, 0],
      ["crop=2*hsub:2*vsub:hsub:vsub:exact=1", 2 * hsub, 2 * vsub, hsub, Math.min(vsub, height - 2 * vsub)]
    ] as const) {
      it(`${format} ${width}x${height} retains plane bytes through ${filter}`, async () => {
        // Select whole samples from independently built two-dimensional planes.
        const expected = Buffer.concat(frames.flatMap(planes => planes.flatMap((rows, plane) => {
          const chroma = plane === 1 || plane === 2;
          const sx = chroma ? hsub : 1;
          const sy = chroma ? vsub : 1;
          const x = Math.floor(left / sx);
          const y = Math.floor(top / sy);
          return rows.slice(y, y + Math.ceil(outHeight / sy))
            .flatMap(row => row.slice(x, x + Math.ceil(outWidth / sx)));
        })));
        const volume = Volume.fromJSON({ "/in.raw": input });
        const reads: [Uint8Array, Buffer][] = [];
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
            "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in.raw",
            "-vf", filter, "-fps_mode", "passthrough", "-pix_fmt", format,
            "-f", "rawvideo", "/out.raw"],
          cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        } as never, volume, memory => observeFiles(memory, { read(_path, bytes) {
          reads.push([bytes, Buffer.from(bytes)]);
          return bytes;
        } }));
        assert.equal(result.exitCode, 0, stderr);
        assert.deepEqual(volume.readFileSync("/out.raw"), expected);
        for (const [bytes, original] of reads) assert.deepEqual(Buffer.from(bytes), original);
        assert.deepEqual(volume.readFileSync("/in.raw"), input);
      });
    }
  }
}
