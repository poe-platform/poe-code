import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import { decodeImage } from "../src/image-ast.js";

// FFmpeg 7.0.2: round the final packet duration independently at 7 fps.
test("bundled ffmpeg uses the final GIF packet duration unless explicitly overridden", async () => {
  const input = Uint8Array.from({ length: 6 * 8 * 6 }, (_, index) => {
    const frame = Math.floor(index / 48), pixel = index % 48;
    return (13 * (pixel % 8) + 29 * Math.floor(pixel / 8) + 37 * frame) % 256;
  });
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, "/in", input);
    for (const finalDelay of [undefined, -1, 17]) {
      const result = await shell.exec(`ffmpeg -v info -y -f rawvideo -pixel_format gray -video_size 8x6 -framerate 7 -i /in -vf null -fps_mode passthrough -c:v gif -pix_fmt gray -gifflags 0 -loop 2 ${finalDelay === undefined ? "" : `-final_delay ${finalDelay}`} -f gif /out`);
      assert.equal(result.exitCode, 0, result.stderr);
      const image = decodeImage(await readFuseFile(fs, "/out"), { animated: true });
      assert.equal(image.width, 8);
      assert.equal(image.pageHeight, 6);
      assert.equal(image.pages, 6);
      assert.deepEqual(image.delay, [140, 150, 140, 140, 140, finalDelay === 17 ? 170 : 140]);
      assert.equal(image.loop, 3); // The image API counts total plays, GIF counts repeats.
      assert.deepEqual(image.data, Uint8Array.from(Array.from(input).flatMap(value => [value, value, value, 255])));
    }
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
