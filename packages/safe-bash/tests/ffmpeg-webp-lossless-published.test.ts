import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeImage } from "@poe-code/image-ast/portable";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled FFmpeg preserves exact RGBA with WebP lossless encoding", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  const pixels = Buffer.from("ff0000ff0000000000ff00800000ffffff0000ff0000000000ff00800000ffff", "hex");
  try {
    await writeFuseFile(fs, "/in", pixels);
    const result = await shell.exec("ffmpeg -v error -y -f rawvideo -pixel_format rgba -video_size 4x2 -i /in -frames:v 1 -c:v libwebp_anim -lossless 1 /out.webp");
    assert.equal(result.exitCode, 0, result.stderr);
    const image = decodeImage(await readFuseFile(fs, "/out.webp"));
    assert.equal(image.width, 4);
    assert.equal(image.height, 2);
    assert.deepEqual(Buffer.from(image.data), pixels);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
