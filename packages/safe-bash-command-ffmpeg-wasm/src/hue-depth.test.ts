import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

for (const [format, depth, subsampled] of [
  ["yuv420p10le", 10, true], ["yuv420p16le", 16, true], ["yuv444p16le", 16, false]
] as const) {
  for (const [width, height] of [[4, 2], [5, 3]] as const) {
    test(`hue desaturates three ${width}x${height} ${format} frames without losing luma bits`, async () => {
      const lumaSamples = width * height;
      const chromaSamples = subsampled ? Math.ceil(width / 2) * Math.ceil(height / 2) : lumaSamples;
      const frameSamples = lumaSamples + 2 * chromaSamples;
      const input = Buffer.alloc(frameSamples * 2 * 3);
      const expected = Buffer.alloc(input.length);
      for (let frame = 0; frame < 3; frame++) {
        for (let sample = 0; sample < frameSamples; sample++) {
          const offset = (frame * frameSamples + sample) * 2;
          const value = sample === 0 ? 0 : sample === 1 ? 2 ** depth - 1
            : (frame * 1237 + sample * 9419 + 1) % (2 ** depth);
          input.writeUInt16LE(value, offset);
          expected.writeUInt16LE(sample < lumaSamples ? value : 2 ** (depth - 1), offset);
        }
      }
      const fs = createMemoryFuseFileSystem();
      const errors: Uint8Array[] = [];
      try {
        await writeFuseFile(fs, "/in", input);
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
            "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf", "hue=s=0",
            "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
          stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes.slice()); } }
        });
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        assert.equal(Buffer.concat(errors).toString(), "");
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      } finally {
        await fs.destroy();
      }
    });
  }
}

// Exact quarter-turn and saturation results exercise signed, full-range chroma.
for (const depth of [10, 16] as const) {
  const midpoint = 2 ** (depth - 1), maximum = 2 ** depth - 1;
  const luma = [1, 63, maximum - 1, maximum];
  const chroma = [0, midpoint - 1, midpoint, maximum, maximum, midpoint, midpoint + 1, 0];
  for (const [filter, expected] of [
    ["hue=s=1", [...luma, ...chroma]],
    ["hue=h=90", [...luma, 1, midpoint, midpoint - 1, maximum, 0, midpoint - 1, midpoint, maximum]],
    ["hue=s=10", [...luma, 0, midpoint - 10, midpoint, maximum, maximum, midpoint, midpoint + 10, 0]],
    ["hue=b=1", [...(depth === 10 ? [103, 165, 1023, 1023] : [6554, 6616, 65535, 65535]), ...chroma]],
    ["hue=b=-1", [...(depth === 10 ? [0, 0, 919, 920] : [0, 0, 58980, 58981]), ...chroma]]
  ] as const) {
    test(`${filter} keeps native ${depth}-bit arithmetic and clipping`, async () => {
      const fs = createMemoryFuseFileSystem();
      const errors: Uint8Array[] = [];
      const input = Buffer.alloc(24);
      [...luma, ...chroma].forEach((value, i) => input.writeUInt16LE(value, i * 2));
      try {
        await writeFuseFile(fs, "/in", input);
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", `yuv444p${depth}le`,
            "-video_size", "2x2", "-i", "/in", "-vf", filter,
            "-pix_fmt", `yuv444p${depth}le`, "-f", "rawvideo", "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
          stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes.slice()); } }
        });
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        const output = Buffer.from(await readFuseFile(fs, "/out"));
        assert.equal(output.length, input.length);
        assert.deepEqual(Array.from({ length: 12 }, (_, i) => output.readUInt16LE(i * 2)), expected);
      } finally {
        await fs.destroy();
      }
    });
  }
}
