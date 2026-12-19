import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Geometry only permutes whole pixels; these flags independently describe the
// source coordinates, without decoding or reconstructing any component words.
const transforms = [
  ["null", false, false, false],
  ["hflip", true, false, false],
  ["vflip", false, true, false],
  ["hflip,hflip", false, false, false],
  ["reverse,hflip", true, false, true],
  ["hflip,reverse,vflip", true, true, true],
  ["hflip,vflip,hflip,vflip", false, false, false]
] as const;

for (const [format, channels] of [["rgb48le", 3], ["rgba64le", 4], ["rgb48be", 3], ["rgba64be", 4]] as const) {
  for (const [width, height] of [[6, 4], [5, 3]] as const) {
    const stride = channels * 2;
    const frameBytes = width * height * stride;
    const input = Buffer.alloc(3 * frameBytes);
    for (let sample = 0; sample < input.length / 2; sample++) {
      const value = (0x1234 + 317 * sample) % 65536;
      if (format.endsWith("le")) input.writeUInt16LE(value, sample * 2);
      else input.writeUInt16BE(value, sample * 2);
    }
    for (const [filter, horizontal, vertical, reverse] of transforms) {
      const expected = Buffer.concat(Array.from({ length: 3 }, (_, frame) =>
        Array.from({ length: width * height }, (_, pixel) => {
          const x = pixel % width;
          const y = Math.floor(pixel / width);
          const offset = (reverse ? 2 - frame : frame) * frameBytes +
            ((vertical ? height - 1 - y : y) * width + (horizontal ? width - 1 - x : x)) * stride;
          return input.subarray(offset, offset + stride);
        })).flat());
      for (const pipe of [false, true]) {
        it(`bundled ffmpeg preserves ${width}x${height} ${format} through ${filter} from ${pipe ? "13-byte stdin" : "file"}`, async () => {
          const fs = createMemoryFuseFileSystem();
          const original = Buffer.from(input);
          const errors: Uint8Array[] = [];
          try {
            await writeFuseFile(fs, "/in.raw", input);
            const result = await createFfmpegCommand().execute({
              args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
                "-video_size", `${width}x${height}`, "-framerate", "4", "-i", pipe ? "pipe:0" : "/in.raw",
                "-vf", filter, "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out.raw"],
              command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
              stdin: pipe ? (async function* () {
                for (let offset = 0; offset < input.length; offset += 13) yield input.subarray(offset, offset + 13);
              })() : toByteSource(""),
              stdout: { async write() {} },
              stderr: { async write(bytes) { errors.push(bytes.slice()); } }
            });
            assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
            assert.equal(Buffer.concat(errors).toString(), "");
            const output = Buffer.from(await readFuseFile(fs, "/out.raw"));
            assert.equal(output.length, input.length);
            assert.deepEqual(output, expected);
            assert.deepEqual(input, original, "stdin bytes remain unchanged");
            assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.raw")), original, "input file remains unchanged");
          } finally {
            await fs.destroy();
          }
        });
      }
    }
  }
}
