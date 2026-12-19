import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg n7.0.2 copies native samples for identical formats and dimensions.
for (const [format, channels] of [
  ["rgb48le", 3], ["rgb48be", 3], ["rgba64le", 4], ["rgba64be", 4],
  ["gray16le", 1], ["gray16be", 1]
] as const) {
  for (const [width, height] of [[6, 4], [5, 3]] as const) {
    for (const source of ["/in.raw", "pipe:0"]) {
      it(`identity neighbor scale retains ${format} words in three ${width}x${height} frames from ${source}`, async () => {
        const input = Buffer.alloc(3 * width * height * channels * 2);
        for (let i = 0; i < input.length / 2; i++) {
          const value = (0x1234 + i * 317) % 65536;
          if (format.endsWith("le")) input.writeUInt16LE(value, i * 2);
          else input.writeUInt16BE(value, i * 2);
        }
        const original = Buffer.from(input);
        const volume = Volume.fromJSON({ "/in.raw": input });
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
            "-video_size", `${width}x${height}`, "-framerate", "4", "-i", source,
            "-vf", "scale=iw:ih:flags=neighbor", "-fps_mode", "passthrough", "-pix_fmt", format,
            "-f", "rawvideo", "/out.raw"],
          cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {
            if (source === "pipe:0") {
              for (let offset = 0; offset < input.length; offset += 13) yield input.subarray(offset, offset + 13);
            }
          })(),
          stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.equal(result.exitCode, 0, stderr);
        assert.deepEqual(volume.readFileSync("/out.raw"), original);
        assert.deepEqual(volume.readFileSync("/in.raw"), original);
        assert.deepEqual(input, original);
      });
    }
  }
}
