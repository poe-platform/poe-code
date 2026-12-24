import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/index.js";
import { imagemagickCommands } from "../../src/commands/imagemagick/index.js";

function jpegComponents(bytes: Uint8Array): number {
  assert.deepEqual([...bytes.subarray(0, 2)], [0xff, 0xd8]);
  for (let offset = 2; offset + 4 < bytes.length;) {
    const marker = bytes[offset + 1]!;
    if (marker === 0xc0 || marker === 0xc2) return bytes[offset + 9]!;
    if (marker === 0xda) break;
    offset += 2 + bytes[offset + 2]! * 256 + bytes[offset + 3]!;
  }
  throw new Error("JPEG has no frame header");
}

test("bundled ImageMagick selects JPEG components from RGB pixels and explicit TrueColor", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    const width = 63, height = 47, data = new Uint8Array(width * height * 4);
    for (let pixel = 0; pixel < width * height; pixel++) {
      const gray = (pixel * 17 + Math.floor(pixel / width) * 7) % 256;
      data.set([gray, gray, gray, 255], pixel * 4);
    }
    for (const colored of [false, true]) {
      // A final-pixel difference also catches incomplete grayscale scans.
      if (colored) data[data.length - 3] = data[data.length - 4]! ^ 1;
      const png = encodeImage({ format: "raw", width, height, data, space: "srgb", channels: 3,
        depth: "uchar", density: 72, hasAlpha: false }, { format: "png", pngColorType: 2 }).data;
      assert.equal(png[25], 2, "input must retain RGB channels");
      await writeFuseFile(fs, "/input.png", png);
      // ImageMagick 7.1.2-37 Q8: achromatic RGB uses one component at all seven qualities.
      for (const quality of [25, 50, 75, 89, 90, 91, 100]) {
        const result = await shell.exec(`magick input.png -quality ${quality} out.jpg`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(jpegComponents(await readFuseFile(fs, "/out.jpg")), colored ? 3 : 1,
          `quality=${quality}, colored=${colored}`);
      }
      const buffered = await shell.exec("magick input.png -quality 75 jpeg:-");
      assert.equal(buffered.exitCode, 0, buffered.stderr);
      assert.equal(jpegComponents(buffered.stdoutBytes), colored ? 3 : 1);
      const explicit = await shell.exec("magick input.png -type TrueColor -quality 75 jpeg:-");
      assert.equal(explicit.exitCode, 0, explicit.stderr);
      assert.equal(jpegComponents(explicit.stdoutBytes), 3);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
