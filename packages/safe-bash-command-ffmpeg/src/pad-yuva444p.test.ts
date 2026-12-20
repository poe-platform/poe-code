import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 preserves all four source planes and draws black as
// Y/U/V/A = 16/128/128/255 (127 alpha for black@0.5).
for (const [filter, size, inset, alpha] of [
  ["null", 8, 0, 255],
  ["pad=iw:ih:0:0:color=black", 8, 0, 255],
  ["pad=iw+4:ih+4:2:2:color=black", 12, 2, 255],
  ["pad=iw+4:ih+4:2:2:color=black@0.5", 12, 2, 127],
  ["pad=iw+4:ih+4:2:2:color=black,crop=iw-4:ih-4:2:2", 8, 0, 255]
] as const) {
  it(`preserves YUVA444P source samples through ${filter}`, async () => {
    const input = Buffer.from(Array.from({ length: 2 * 4 * 64 }, (_, index) => {
      const x = index % 8;
      const y = Math.floor(index / 8) % 8;
      const plane = Math.floor(index / 64) % 4;
      const frame = Math.floor(index / 256);
      return (7 * x + 11 * y + 19 * frame + 47 * plane) % 256;
    }));
    const expected = Buffer.from(Array.from({ length: 2 * 4 * size * size }, (_, index) => {
      const x = index % size - inset;
      const y = Math.floor(index / size) % size - inset;
      const plane = Math.floor(index / (size * size)) % 4;
      const frame = Math.floor(index / (4 * size * size));
      return x >= 0 && x < 8 && y >= 0 && y < 8
        ? input[frame * 256 + plane * 64 + y * 8 + x]!
        : [16, 128, 128, alpha][plane]!;
    }));
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuva444p",
        "-video_size", "8x8", "-framerate", "4", "-i", "/in", "-vf", filter,
        "-fps_mode", "passthrough", "-pix_fmt", "yuva444p", "-bitexact", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(volume.readFileSync("/out"), expected);
  });
}
