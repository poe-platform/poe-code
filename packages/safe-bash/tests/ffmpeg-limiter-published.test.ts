import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

const width = 8, height = 6, frames = 4;
for (const format of ["gray", "gray16le"]) {
  test(`bundled FFmpeg limiter preserves ${format} samples and plane selection (${width}x${height}/${frames})`, async () => {
    const highDepth = format === "gray16le";
    const minimum = highDepth ? 4096 : 32;
    const maximum = highDepth ? 49152 : 192;
    const input = Buffer.alloc(width * height * frames * (highDepth ? 2 : 1));
    const limited = Buffer.alloc(input.length);
    // Independently modeled samples and clamps, verified against FFmpeg 7.0.2.
    for (let t = 0; t < frames; t++) {
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const index = (t * height + y) * width + x;
          const sample = highDepth ? (3013 * x + 7029 * y + 9037 * t) % 65536 : (13 * x + 29 * y + 37 * t) % 256;
          const clamped = Math.max(minimum, Math.min(maximum, sample));
          if (highDepth) {
            input.writeUInt16LE(sample, index * 2);
            limited.writeUInt16LE(clamped, index * 2);
          } else {
            input[index] = sample;
            limited[index] = clamped;
          }
        }
      }
    }
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    try {
      await writeFuseFile(fs, "/in", input);
      for (const [filter, expected] of [
        ["null", input],
        [`limiter=min=${minimum}:max=${maximum}:planes=0`, input],
        [`limiter=min=${minimum}:max=${maximum}:planes=1`, limited]
      ] as const) {
        const result = await shell.exec(`ffmpeg -v error -y -f rawvideo -pixel_format ${format} -video_size ${width}x${height} -framerate 4 -i /in -vf ${filter} -fps_mode passthrough -pix_fmt ${format} -bitexact -f rawvideo /out`);
        assert.equal(result.exitCode, 0, `${filter}: ${result.stderr}`);
        assert.equal(result.stderr, "");
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected, filter);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
