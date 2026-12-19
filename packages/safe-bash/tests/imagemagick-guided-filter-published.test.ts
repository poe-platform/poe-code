import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled ImageMagick applies self-guided filtering and preserves output on invalid geometry", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands({ limits: { maxInputBytes: 65536 } }));
  try {
    await writeFuseFile(fs, "/in.rgba", Uint8Array.from([10, 20, 30, 255, 60, 70, 80, 255, 150, 160, 170, 255, 200, 210, 220, 255]));
    const input = await shell.exec("magick -size 2x2 -depth 8 rgba:/in.rgba PNG32:/in.png");
    assert.equal(input.exitCode, 0, input.stderr);
    const result = await shell.exec("magick /in.png -guided-filter 1x0.01 -depth 8 rgba:/out.rgba");
    assert.equal(result.exitCode, 0, result.stderr);
    const expected = Uint8Array.from([20, 30, 40, 255, 65, 75, 85, 255, 145, 155, 165, 255, 190, 200, 210, 255]);
    assert.deepEqual(await readFuseFile(fs, "/out.rgba"), expected);
    const invalid = await shell.exec("magick /in.png -guided-filter invalid -depth 8 rgba:/out.rgba");
    assert.notEqual(invalid.exitCode, 0);
    assert.ok(invalid.stderr.includes("guided-filter"));
    assert.deepEqual(await readFuseFile(fs, "/out.rgba"), expected);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
