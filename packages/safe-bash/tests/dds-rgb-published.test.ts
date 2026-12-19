import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

for (const alpha of [false, true]) test(`bundled magick round-trips uncompressed ${alpha ? "RGBA" : "RGB"} DDS`, async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  const pixels = Uint8Array.from([
    10, 20, 30, 255, 60, 70, 80, alpha ? 128 : 255, 100, 110, 120, alpha ? 0 : 255,
    150, 160, 170, alpha ? 64 : 255, 200, 210, 220, 255, 250, 240, 230, alpha ? 192 : 255
  ]);
  try {
    await writeFuseFile(fs, "/input.rgba", pixels);
    for (const command of [
      "magick -size 3x2 -depth 8 rgba:/input.rgba PNG32:/input.png",
      `magick /input.png ${alpha ? "" : "-alpha off "}-define dds:compression=none /output.dds`,
      "magick /output.dds /back.png",
      "magick /back.png -depth 8 rgba:/back.rgba"
    ]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    assert.deepEqual(await readFuseFile(fs, "/back.rgba"), pixels);
    const metadata = await shell.exec("magick /output.dds -format '%wx%h' info:");
    assert.equal(metadata.exitCode, 0, metadata.stderr);
    assert.equal(metadata.stdout, "3x2");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
