import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-hysteresis.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: four synchronized gray frames with a value-50
// bridge between regions and a second base seed of value 80 on even frames.
test("bundled ffmpeg grows hysteresis components and preserves gray frames", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  const base = Buffer.from(reference.base, "hex");
  const alternate = Buffer.from(reference.alternate, "hex");
  try {
    await writeFuseFile(fs, "/base", base);
    await writeFuseFile(fs, "/alternate", alternate);
    for (const [threshold, expected] of Object.entries(reference.outputs)) {
      const result = await shell.exec(`ffmpeg -y -v error -f rawvideo -pixel_format gray -video_size 8x6 -framerate 4 -i /base -f rawvideo -pixel_format gray -video_size 8x6 -framerate 4 -i /alternate -filter_complex '[0:v][1:v]hysteresis=threshold=${threshold}:planes=1[out]' -map '[out]' -fps_mode passthrough -pix_fmt gray -bitexact -f rawvideo /out`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(expected, "hex"), `threshold ${threshold}`);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/base")), base);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/alternate")), alternate);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("bundled hysteresis uses diagonal neighbors without wrapping rows or including threshold equality", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, "/base", Buffer.from([255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255]));
    await writeFuseFile(fs, "/alternate", Buffer.from([120, 0, 0, 200, 0, 140, 0, 0, 0, 0, 100, 0]));
    const result = await shell.exec("ffmpeg -v error -f rawvideo -pixel_format gray -video_size 4x3 -framerate 4 -i /base -f rawvideo -pixel_format gray -video_size 4x3 -framerate 4 -i /alternate -filter_complex '[0:v][1:v]hysteresis=threshold=100:planes=1[out]' -map '[out]' -fps_mode passthrough -pix_fmt gray -bitexact -f rawvideo /out");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from([120, 0, 0, 0, 0, 140, 0, 0, 0, 0, 0, 0]));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
