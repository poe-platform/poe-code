import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled image-ast preserves the first MNG frame in ImageMagick decoding", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  const data = Uint8Array.from([[0, 0, 255, 255], [0, 255, 0, 255], [255, 0, 0, 255]]
    .flatMap(color => Array.from({ length: 6 }, () => color).flat()));
  try {
    // Recorded ImageMagick 7.1.2-35/-38 timing: 1/25/50 centiseconds.
    for (const first of [0, 20]) for (const retained of [false, true]) {
      const image = sharp(data, { raw: { width: 3, height: 6, channels: 4 }, filesystem: fs })
        .gif({ pageHeight: 2, delay: [first, 250, 500], loop: 4 }).toFormat("mng");
      if (retained) await image.toFile("/input.mng");
      else await writeFuseFile(fs, "/input.mng", image.toBufferSync());
      const metadata = await shell.exec("identify -format '%n:%wx%h:%T;' /input.mng");
      assert.equal(metadata.exitCode, 0, metadata.stderr);
      assert.equal(metadata.stderr, "");
      assert.equal(metadata.stdout, `3:3x2:${first === 0 ? 1 : 2};3:3x2:25;3:3x2:50;`);
      const decoded = await shell.exec("magick /input.mng -depth 8 rgba:/pixels");
      assert.equal(decoded.exitCode, 0, decoded.stderr);
      assert.equal(decoded.stderr, "");
      assert.deepEqual(await readFuseFile(fs, "/pixels"), data);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
