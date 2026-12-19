import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg n7.0.2 uses planarCopyWrapper for identical formats and dimensions.
// Include out-of-range luma/chroma, low word bits, alpha, and odd chroma extents.
for (const [format, hsub, vsub, depth, alpha] of [
  ["yuv420p", 2, 2, 8, false], ["yuv422p", 2, 1, 8, false],
  ["yuv444p", 1, 1, 8, false], ["yuva420p", 2, 2, 8, true],
  ["yuva444p", 1, 1, 8, true], ["yuv420p10le", 2, 2, 10, false],
  ["yuv420p16le", 2, 2, 16, false], ["yuv444p10le", 1, 1, 10, false],
  ["yuv444p16le", 1, 1, 16, false]
] as const) {
  for (const [width, height] of [[4, 4], [7, 5]] as const) {
    const planeSizes = [width * height, Math.ceil(width / hsub) * Math.ceil(height / vsub),
      Math.ceil(width / hsub) * Math.ceil(height / vsub), ...(alpha ? [width * height] : [])];
    const input = Buffer.from(Array.from({ length: 2 }, (_, frame) =>
      planeSizes.flatMap((size, plane) => Array.from({ length: size }, (_, i) => {
        const value = i === 0 ? 0 : i === 1 ? 2 ** depth - 1 : (frame * 53 + plane * 83 + i * 317) % 2 ** depth;
        return depth === 8 ? [value] : [value & 255, value >> 8];
      }).flat())
    ).flat());
    for (const filter of [`scale=${width}:${height}:flags=neighbor`, "null"]) {
      it(`${filter} preserves every ${format} sample in two ${width}x${height} frames`, async () => {
        const original = Buffer.from(input);
        const volume = Volume.fromJSON({ "/in.raw": input });
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
            "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in.raw",
            "-vf", filter, "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out.raw"],
          cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.equal(result.exitCode, 0, stderr);
        assert.deepEqual(volume.readFileSync("/out.raw"), original);
        assert.deepEqual(volume.readFileSync("/in.raw"), original);
        assert.deepEqual(input, original);
      });
    }
  }
}
