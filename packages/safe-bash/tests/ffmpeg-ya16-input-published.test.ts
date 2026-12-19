import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const endian of ["le", "be"]) {
  for (const [width, height] of [[4, 2], [5, 3]] as const) {
    it(`bundled ffmpeg retains packed ya16${endian} words at ${width}x${height}`, async () => {
      // FFmpeg n7.0.2 pixdesc.c: each pixel is a full-depth Y word followed by A.
      const input = Buffer.alloc(width * height * 4 * 3);
      const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
      for (let pixel = 0; pixel < width * height * 3; pixel++) {
        view.setUint16(pixel * 4, (0x1234 + pixel * 317) % 65536, endian === "le");
        view.setUint16(pixel * 4 + 2, [0, 1, 0x1234, 0x8001, 0xfffe, 0xffff][pixel % 6]!, endian === "le");
      }
      const original = Buffer.from(input);
      const oppositeEndian = Buffer.from(input).swap16();
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/in.raw", input);
        for (const [source, copy, target, expected] of [
          ["/in.raw", false, endian, original],
          ["pipe:0", false, endian, original],
          ["/in.raw", true, endian, original],
          ["pipe:0", true, endian, original],
          ["pipe:0", false, endian === "le" ? "be" : "le", oppositeEndian]
        ] as const) {
          const errors: Uint8Array[] = [];
          const result = await createFfmpegCommand().execute({
            command: "ffmpeg", args: ["-y", "-v", "error", "-f", "rawvideo", "-pixel_format", `ya16${endian}`,
              "-video_size", `${width}x${height}`, "-framerate", "4", "-i", source,
              ...(copy ? ["-c:v", "copy"] : ["-vf", "null"]), "-fps_mode", "passthrough",
              "-pix_fmt", `ya16${target}`, "-f", "rawvideo", "/out.raw"],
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
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), expected, `${source} copy=${copy} ${target}`);
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.raw")), original);
          assert.deepEqual(input, original);
        }
      } finally {
        await fs.destroy();
      }
    });
  }
}

for (const [format, bytesPerPixel] of [["ya8", 2], ["gray16le", 2], ["gray16be", 2]] as const) {
  it(`bundled ffmpeg keeps ${format} sibling bytes through null`, async () => {
    const input = Buffer.from(Array.from({ length: 5 * 3 * bytesPerPixel * 3 }, (_, i) => (17 + i * 29) % 256));
    const original = Buffer.from(input);
    const fs = createMemoryFuseFileSystem();
    const errors: Uint8Array[] = [];
    try {
      await writeFuseFile(fs, "/in.raw", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
          "-video_size", "5x3", "-framerate", "4", "-i", "/in.raw", "-vf", "null",
          "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out.raw"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), original);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.raw")), original);
      assert.deepEqual(input, original);
    } finally {
      await fs.destroy();
    }
  });
}
