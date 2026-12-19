import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/index.js";
import { imagemagickCommands } from "../../src/commands/imagemagick/index.js";

test("bundled ImageMagick honors TrueColor JPEG output for single-channel PNG", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    const width = 17, height = 9, data = new Uint8Array(width * height * 4);
    for (let pixel = 0; pixel < width * height; pixel++) {
      data.set([pixel, pixel, pixel, 255], pixel * 4);
    }
    const png = encodeImage({ width, height, data, format: "raw", space: "b-w", channels: 1,
      depth: "uchar", density: 72, hasAlpha: false }, { format: "png", pngColorType: 0 }).data;
    assert.equal(png[25], 0);
    await writeFuseFile(fs, "/gray.png", png);
    for (const type of ["", "-type TrueColor"]) {
      const result = await shell.exec(`magick gray.png ${type} -quality 75 jpeg:-`);
      assert.equal(result.exitCode, 0, result.stderr);
      const bytes = result.stdoutBytes;
      let components: number | undefined;
      for (let offset = 2; offset + 4 < bytes.length;) {
        const marker = bytes[offset + 1]!;
        if (marker === 0xc0 || marker === 0xc2) components = bytes[offset + 9];
        if (marker === 0xda) break;
        offset += 2 + bytes[offset + 2]! * 256 + bytes[offset + 3]!;
      }
      assert.equal(components, type ? 3 : 1);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
