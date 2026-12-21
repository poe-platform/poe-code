import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 null preserves all four little-endian planes byte for byte.
for (const [width, height, frames] of [[8, 6, 4], [32, 24, 4], [32, 24, 12], [3, 1, 2]] as const) {
  test(`bundled ffmpeg preserves YUVA444P16LE samples in ${frames} ${width}x${height} frames`, async () => {
    const input = Buffer.alloc(width * height * frames * 8);
    let offset = 0;
    for (let t = 0; t < frames; t++) {
      for (let plane = 0; plane < 4; plane++) {
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            input.writeUInt16LE((3013 * x + 7029 * y + 9037 * t + 11053 * plane) % 65536, offset);
            offset += 2;
          }
        }
      }
    }
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs }).use(ffmpegCommands());
    try {
      await writeFuseFile(fs, "/in.raw", input);
      const result = await shell.exec(`ffmpeg -v error -f rawvideo -pixel_format yuva444p16le -video_size ${width}x${height} -framerate 4 -i /in.raw -vf null -fps_mode passthrough -pix_fmt yuva444p16le -bitexact -f rawvideo /out.raw`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), input);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.raw")), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
