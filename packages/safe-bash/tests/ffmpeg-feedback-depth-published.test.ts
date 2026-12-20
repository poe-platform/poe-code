import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

for (const filter of ["null", "hflip"]) {
  test(`bundled FFmpeg preserves 10-bit YUV420 samples through feedback ${filter}`, async () => {
    const input = Buffer.alloc(384);
    const expected = Buffer.alloc(input.length);
    let offset = 0;
    // Two 8x8 frames: full-size Y followed by half-width, half-height U and V.
    // FFmpeg 7.0.2 preserves null exactly and reverses only each plane's rectangle.
    for (let frame = 0; frame < 2; frame++) for (let plane = 0; plane < 3; plane++) {
      const size = plane === 0 ? 8 : 4;
      const start = plane === 0 ? 2 : 1;
      const end = plane === 0 ? 6 : 3;
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const sourceX = filter === "hflip" && x >= start && x < end && y >= start && y < end
          ? start + end - 1 - x : x;
        input.writeUInt16LE(64 + (13 * x + 23 * y + 31 * frame + 97 * plane) % 800, offset);
        expected.writeUInt16LE(64 + (13 * sourceX + 23 * y + 31 * frame + 97 * plane) % 800, offset);
        offset += 2;
      }
    }
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await shell.exec("ffmpeg -v error -f rawvideo -pixel_format yuv420p10le -video_size 8x8 "
        + "-framerate 4 -i /in -filter_complex '[0:v][loop]feedback=x=2:y=2:w=4:h=4[out][crop];"
        + `[crop]${filter}[loop]' -map '[out]' -fps_mode passthrough -pix_fmt yuv420p10le -bitexact -f rawvideo /out`,
      { signal: AbortSignal.timeout(10000) });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
