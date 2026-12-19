import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/portable.js";

test("bundled ImageMagick reshapes PNG pixels and preserves output on invalid dimensions", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  const pixels = Uint8Array.from([
    10, 20, 30, 255, 60, 70, 80, 128, 100, 110, 120, 0,
    150, 160, 170, 64, 200, 210, 220, 255, 250, 240, 230, 192
  ]);
  try {
    await writeFuseFile(fs, "/input.rgba", pixels);
    const input = await shell.exec("magick -size 3x2 -depth 8 rgba:/input.rgba PNG32:/input.png");
    assert.equal(input.exitCode, 0, input.stderr);
    const result = await shell.exec("magick /input.png -reshape 2x3 -depth 8 -write rgba:/output.rgba -format '%wx%h' info:");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "2x3");
    assert.deepEqual(await readFuseFile(fs, "/output.rgba"), pixels);
    const invalid = await shell.exec("convert /input.png -reshape 2x2 rgba:/output.rgba");
    assert.notEqual(invalid.exitCode, 0);
    assert.ok(invalid.stderr.includes("image pixel count does not match '-reshape' dimensions"));
    assert.deepEqual(await readFuseFile(fs, "/output.rgba"), pixels);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
