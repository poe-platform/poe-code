import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recorded bytes: scalar, single-thread and 16-thread runs agree.
// Two frames of the same ramp, with the second frame rotated by one sample.
const expected: Record<number, string> = {
  "8": "0000000001051338628183d6feffffff0000000001051238628183d6feffffff0000000001051338628183d6feffffff0000000001051238628183d6feffffff00000001041338628282d7feffffff0000000001051338628282d7fdffffff0000000001041338628282d7feffffff0000000001051338628282d7fdffffff00",
  "16": "0000000001051338628182d6feffffff0000000001041338628183d6feffffff0000000001051238628182d6feffffff0000000002041337628183d6feffffff0000000001051338628182d6feffffff0000000001041338628183d6feffffff0000000001051238628182d6feffffff0000000002041338628183d6feffffff0000000001051338628182d6feffffff0000000001041338628183d6feffffff0000000001051238628182d6feffffff0000000002041337628183d6feffffff0000000001051338628182d6feffffff0000000001041338628183d6feffffff0000000001051238628182d6feffffff0000000002041338628183d6feffffff00000001041338628182d6feffffff0000000001051238628282d7feffffff0000000001051338628183d6feffffff0000000001051238618282d7fdffffff0000000001041338628182d6feffffff0000000001051238628282d7feffffff0000000001051338628183d6feffffff0000000001051238618282d7fdffffff0000000001041338628182d6feffffff0000000001051238628282d7feffffff0000000001051338628183d6feffffff0000000001051238618282d7fdffffff0000000001041338628182d6feffffff0000000001051238628282d7feffffff0000000001051338628183d6feffffff0000000001051238618282d7fdffffff00"
};
const ramp = [0, 1, 15, 16, 17, 20, 32, 64, 100, 127, 128, 200, 234, 235, 240, 255];

for (const depth of [10, 16]) {
  for (const size of [8, 16]) {
    for (const colored of [false, true]) {
      it(`converts limited-range yuv444p${depth}le ${size}x${size} ${colored ? "colored" : "neutral"} luma to gray8`, async () => {
        const samples = size * size;
        const input = Buffer.alloc(samples * 3 * 2 * 2);
        for (let frame = 0; frame < 2; frame++) {
          for (let plane = 0; plane < 3; plane++) {
            for (let pixel = 0; pixel < samples; pixel++) {
              const value = plane === 0 ? ramp[(pixel + frame) % ramp.length]!
                : colored ? (plane === 1 ? 16 : 240) : 128;
              input.writeUInt16LE(value * 2 ** (depth - 8), ((frame * 3 + plane) * samples + pixel) * 2);
            }
          }
        }
        const volume = Volume.fromJSON({ "/in": input });
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          command: "ffmpeg",
          args: ["-v", "error", "-f", "rawvideo", "-pixel_format", `yuv444p${depth}le`,
            "-video_size", `${size}x${size}`, "-framerate", "4", "-color_range", "tv", "-i", "/in",
            "-vf", "null", "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
          cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), expected[size]);
        assert.deepEqual(volume.readFileSync("/in"), input);
      });
    }
  }
}
