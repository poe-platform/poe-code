import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import { decodeImage } from "../src/image-ast.js";

// FFmpeg 7.0.2 reference: source PTS 0,1,3,4,6,7 at 4 fps, final_delay=17.
test("bundled ffmpeg preserves presentation gaps in animated GIF delays", async () => {
  const input = Uint8Array.from({ length: 6 * 8 * 6 }, (_, index) => {
    const frame = Math.floor(index / 48), pixel = index % 48;
    return (13 * (pixel % 8) + 29 * Math.floor(pixel / 8) + 37 * frame) % 256;
  });
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await shell.exec("ffmpeg -v info -f rawvideo -pixel_format gray -video_size 8x6 -framerate 4 -i /in -vf 'setpts=PTS+floor(N/2)' -fps_mode passthrough -c:v gif -pix_fmt gray -gifflags 0 -loop 2 -final_delay 17 -f gif /out");
    assert.equal(result.exitCode, 0, result.stderr);
    const image = decodeImage(await readFuseFile(fs, "/out"), { animated: true });
    assert.equal(image.width, 8);
    assert.equal(image.pageHeight, 6);
    assert.equal(image.pages, 6);
    assert.deepEqual(image.delay, [250, 500, 250, 500, 250, 170]);
    assert.equal(image.loop, 3); // The image API counts total plays, GIF counts repeats.
    assert.deepEqual(image.data, Uint8Array.from(Array.from(input).flatMap(value => [value, value, value, 255])));
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
