import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const chroma of ["420", "444"]) {
  for (const [width, height] of [[4, 2], [5, 3]] as const) {
    it(`bundled ffmpeg retains three yuv${chroma}p16be frames at ${width}x${height}`, async () => {
      // FFmpeg pixdesc.c: Y, U, V planes use 16-bit words; 420 chroma rounds up.
      const chromaSamples = chroma === "420" ? Math.ceil(width / 2) * Math.ceil(height / 2) : width * height;
      const input = Buffer.alloc((width * height + 2 * chromaSamples) * 2 * 3);
      for (let sample = 0; sample < input.length / 2; sample++) {
        input.writeUInt16BE((0x1234 + sample * 317) % 65536, sample * 2);
      }
      const original = Buffer.from(input);
      const littleEndian = Buffer.from(input).swap16();
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/in.raw", input);
        for (const [source, mode, endian, expected] of [
          ["/in.raw", "null", "be", original],
          ["pipe:0", "null", "be", original],
          ["/in.raw", "copy", "be", original],
          ["pipe:0", "copy", "be", original],
          ["pipe:0", "null", "le", littleEndian]
        ] as const) {
          const errors: Uint8Array[] = [];
          const result = await createFfmpegCommand().execute({
            command: "ffmpeg", args: ["-y", "-v", "error", "-f", "rawvideo", "-pixel_format", `yuv${chroma}p16be`,
              "-video_size", `${width}x${height}`, "-framerate", "4", "-i", source,
              ...(mode === "copy" ? ["-c:v", "copy"] : ["-vf", "null"]), "-fps_mode", "passthrough",
              "-pix_fmt", `yuv${chroma}p16${endian}`, "-f", "rawvideo", "/out.raw"],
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
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), expected, `${source} ${mode} ${endian}`);
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.raw")), original);
          assert.deepEqual(input, original);
        }
      } finally {
        await fs.destroy();
      }
    });
  }
}
