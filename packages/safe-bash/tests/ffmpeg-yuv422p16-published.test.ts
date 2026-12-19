import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const format of ["yuv422p16le", "yuv422p16be", "yuv422p"]) {
  for (const [width, height] of [[4, 2], [5, 3]] as const) {
    // FFmpeg n7.0.2 pixdesc.c: planar Y, U, V; chroma is ceil(width/2) by height.
    const samples = (width + 2 * Math.ceil(width / 2)) * height;
    const wordBytes = format === "yuv422p" ? 1 : 2;
    const frameBytes = samples * wordBytes;
    const input = Buffer.alloc(frameBytes * 3);
    for (let sample = 0; sample < samples * 3; sample++) {
      const value = (0x1234 + sample * 317) % 65536;
      if (wordBytes === 1) input[sample] = value & 255;
      else if (format.endsWith("le")) input.writeUInt16LE(value, sample * 2);
      else input.writeUInt16BE(value, sample * 2);
    }
    for (const source of ["/in.raw", "pipe:0"]) {
      test(`bundled ffmpeg preserves ${format} at ${width}x${height} from ${source}`, async () => {
        const fs = createMemoryFuseFileSystem();
        const original = Buffer.from(input);
        try {
          await writeFuseFile(fs, "/in.raw", input);
          for (const mode of ["null", "copy", "first-two"]) {
            const converted = mode === "first-two" && wordBytes === 2;
            const target = converted ? (format.endsWith("le") ? "yuv422p16be" : "yuv422p16le") : format;
            const expected = mode === "first-two" ? original.subarray(0, 2 * frameBytes) : original;
            const errors: Uint8Array[] = [];
            const result = await createFfmpegCommand().execute({
              command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
                "-video_size", `${width}x${height}`, "-framerate", "4", "-i", source,
                ...(mode === "copy" ? ["-c:v", "copy"] : ["-vf", "null"]),
                ...(mode === "first-two" ? ["-frames:v", "2"] : []),
                "-fps_mode", "passthrough", "-pix_fmt", target, "-f", "rawvideo", "/out.raw"],
              fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
              stdin: (async function* () {
                if (source === "pipe:0") {
                  for (let offset = 0; offset < input.length; offset += 13) yield input.subarray(offset, offset + 13);
                }
              })(),
              stdout: { async write() {} },
              stderr: { async write(bytes) { errors.push(bytes.slice()); } }
            });
            assert.equal(result.exitCode, 0, `${mode}: ${Buffer.concat(errors).toString()}`);
            assert.equal(Buffer.concat(errors).toString(), "");
            assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")),
              converted ? Buffer.from(expected).swap16() : expected, mode);
            assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.raw")), original);
            assert.deepEqual(input, original);
          }
        } finally {
          await fs.destroy();
        }
      });
    }
  }
}
