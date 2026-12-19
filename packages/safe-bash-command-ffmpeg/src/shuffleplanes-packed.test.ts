import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 admits one-plane formats when all four requested planes are zero.
// Keeping that plane must preserve every byte, including alpha and 16-bit low bits.
for (const [format, bytesPerPixel] of [
  ["rgb24", 3], ["bgr24", 3], ["rgba", 4], ["bgra", 4],
  ["rgb48le", 6], ["rgb48be", 6], ["rgba64le", 8], ["rgba64be", 8],
  ["gray", 1], ["gray16le", 2], ["gray16be", 2]
] as const) {
  for (const [width, height] of [[4, 2], [5, 3]] as const) {
    it(`preserves three ${width}x${height} ${format} frames with all-zero plane mappings`, async () => {
      const input = Buffer.from(Array.from({ length: width * height * bytesPerPixel * 3 },
        (_, index) => (index * 73 + 7) & 255));
      const volume = Volume.fromJSON({ "/in.raw": input });
      const stderr: Uint8Array[] = [];
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
          "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in.raw",
          ...(width === 4 ? ["-vf", "shuffleplanes=0:0:0:0"]
            : ["-filter_complex", "[0:v]shuffleplanes=map3=0:map1=0:map0=0:map2=0[out]", "-map", "[out]"]),
          "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out.raw"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr.push(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      assert.deepEqual(volume.readFileSync("/out.raw"), input);
      assert.deepEqual(volume.readFileSync("/in.raw"), input);
    });
  }
}
