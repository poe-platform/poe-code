import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const [format, channels] of [["rgb48le", 3], ["rgba64le", 4]] as const) {
  for (const source of ["/in.raw", "pipe:0"]) {
    it(`bundled ffmpeg transposes ${format} words from ${source} without losing precision`, async () => {
      const stride = channels * 2;
      const input = Buffer.alloc(3 * 6 * stride);
      for (let sample = 0; sample < input.length / 2; sample++) {
        input.writeUInt16LE((0x1234 + 317 * sample) % 65536, sample * 2);
      }
      const original = Buffer.from(input);
      const filter = source === "/in.raw" ? "transpose=1" : "transpose=1,reverse,transpose=2";
      const frames = source === "/in.raw" ? [0, 1, 2] : [2, 1, 0];
      const order = source === "/in.raw" ? [3, 0, 4, 1, 5, 2] : [0, 1, 2, 3, 4, 5];
      const expected = Buffer.concat(frames.flatMap(frame => order.map(pixel =>
        input.subarray((frame * 6 + pixel) * stride, (frame * 6 + pixel + 1) * stride))));
      const fs = createMemoryFuseFileSystem();
      const errors: Uint8Array[] = [];
      try {
        await writeFuseFile(fs, "/in.raw", input);
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
            "-video_size", "3x2", "-framerate", "4", "-i", source, "-vf", filter,
            "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out.raw"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {
            if (source === "pipe:0") {
              for (let offset = 0; offset < input.length; offset += 13) yield input.subarray(offset, offset + 13);
            }
          })(),
          stdout: { async write() {} },
          stderr: { async write(bytes) { errors.push(bytes.slice()); } }
        });
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), expected);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.raw")), original);
        assert.deepEqual(input, original);
      } finally {
        await fs.destroy();
      }
    });
  }
}
