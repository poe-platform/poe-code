import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import reference from "../../safe-bash-command-ffmpeg/src/rawvideo-yuvj444p.fixture.json" with { type: "json" };

test("bundled FFmpeg writes full-range planar rawvideo from RGB and JPEG", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, "/in.rgb", Buffer.from(Array.from({ length: 256 }, (_, i) => [i, i, i]).flat()));
    const result = await shell.exec("ffmpeg -v error -y -f rawvideo -pixel_format rgb24 -video_size 16x16 -i /in.rgb -pix_fmt yuvj444p -f rawvideo /out");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")),
      Buffer.concat([Buffer.from(Array.from({ length: 256 }, (_, i) => i)), Buffer.alloc(512, 128)]));
    await writeFuseFile(fs, "/in.jpg", Buffer.from(reference.jpeg, "base64"));
    const jpeg = await shell.exec("ffmpeg -v error -y -i /in.jpg -pix_fmt yuvj444p -f rawvideo /out");
    assert.equal(jpeg.exitCode, 0, jpeg.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(reference.jpegExpected, "base64"));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
