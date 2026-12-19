import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/portable.js";

test("bundled ImageMagick applies affine settings and preserves output on invalid matrices", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    const result = await shell.exec("magick -size 3x2 xc:red -affine 2,0,0,3,2,3 -transform +affine -depth 8 rgba:/out.rgba");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    const expected = Uint8Array.from({ length: 8 * 8 * 4 }, (_, index) => index % 4 === 0 || index % 4 === 3 ? 255 : 0);
    assert.deepEqual(await readFuseFile(fs, "/out.rgba"), expected);
    const invalid = await shell.exec("magick -size 1x1 xc:blue -affine 1,2,2,4,0,0 -transform rgba:/out.rgba");
    assert.equal(invalid.exitCode, 1);
    assert.ok(invalid.stderr.includes("indeterminate matrix"));
    assert.deepEqual(await readFuseFile(fs, "/out.rgba"), expected);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
