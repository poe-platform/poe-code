import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const depth of [10, 16]) {
  for (const [width, height] of [[4, 2], [5, 3]] as const) {
    // Planar YUV420 stores whole little-endian words, rounding chroma dimensions up.
    const samples = [width * height, Math.ceil(width / 2) * Math.ceil(height / 2),
      Math.ceil(width / 2) * Math.ceil(height / 2)];
    const frames = [0, 1, 2].map(frame => samples.map((size, plane) => {
      const bytes = Buffer.alloc(size * 2);
      for (let sample = 0; sample < size; sample++) {
        bytes.writeUInt16LE((0x1234 + plane * 7907 + sample * 317 + frame * 1701) % 2 ** depth, sample * 2);
      }
      return bytes;
    }));
    const input = Buffer.concat(frames.flat());
    const original = Buffer.from(input);
    const format = `yuv420p${depth}le`;
    for (const source of ["/in.raw", "pipe:0"]) {
      it(`bundled ffmpeg shuffles full-depth ${format} planes at ${width}x${height} from ${source}`, async () => {
        const fs = createMemoryFuseFileSystem();
        try {
          await writeFuseFile(fs, "/in.raw", input);
          for (const [filter, mapping] of [
            ["null", [0, 1, 2]],
            ["shuffleplanes=0:1:2:0", [0, 1, 2]],
            ["shuffleplanes=0:2:1:0", [0, 2, 1]],
            ["shuffleplanes=0:1:1:0", [0, 1, 1]],
            ["shuffleplanes=0:2:2:0", [0, 2, 2]]
          ] as const) {
            // Reordering the original planes is an independent byte-permutation oracle.
            const expected = Buffer.concat(frames.flatMap(planes => mapping.map(plane => planes[plane]!)));
            const errors: Uint8Array[] = [];
            const result = await createFfmpegCommand().execute({
              command: "ffmpeg", args: ["-y", "-v", "error", "-f", "rawvideo", "-pixel_format", format,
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
            assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), expected, filter);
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
