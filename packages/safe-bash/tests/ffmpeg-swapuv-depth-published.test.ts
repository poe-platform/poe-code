import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const depth of [10, 16]) {
  for (const [width, height] of [[4, 2], [5, 3]] as const) {
    const format = `yuv420p${depth}le`;
    const planeSizes = [width * height, Math.ceil(width / 2) * Math.ceil(height / 2),
      Math.ceil(width / 2) * Math.ceil(height / 2)];
    const frames = Array.from({ length: 3 }, (_, frame) => planeSizes.map((size, plane) => {
      const bytes = Buffer.alloc(size * 2);
      for (let sample = 0; sample < size; sample++) {
        bytes.writeUInt16LE((0x1234 + plane * 7907 + sample * 317 + frame * 1701) % (2 ** depth), sample * 2);
      }
      return bytes;
    }));
    const input = Buffer.concat(frames.flat());
    // FFmpeg vf_swapuv.c exchanges U/V planes without changing any sample bits.
    const swapped = Buffer.concat(frames.flatMap(([y, u, v]) => [y!, v!, u!]));
    for (const source of ["/in.raw", "pipe:0"]) {
      test(`bundled ffmpeg swaps ${format} planes at ${width}x${height} from ${source}`, async () => {
        const fs = createMemoryFuseFileSystem();
        const original = Buffer.from(input);
        try {
          await writeFuseFile(fs, "/in.raw", input);
          for (const filter of ["null", "swapuv", "swapuv,swapuv"]) {
            const errors: Uint8Array[] = [];
            const result = await createFfmpegCommand().execute({
              command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
                "-video_size", `${width}x${height}`, "-framerate", "4", "-i", source,
                "-vf", filter, "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out.raw"],
              fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
              stdin: (async function* () {
                if (source === "pipe:0") {
                  for (let offset = 0; offset < input.length; offset += 13) yield input.subarray(offset, offset + 13);
                }
              })(),
              stdout: { async write() {} },
              stderr: { async write(bytes) { errors.push(bytes.slice()); } }
            });
            assert.equal(result.exitCode, 0, `${filter}: ${Buffer.concat(errors).toString()}`);
            assert.equal(Buffer.concat(errors).toString(), "");
            assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), filter === "swapuv" ? swapped : original, filter);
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
