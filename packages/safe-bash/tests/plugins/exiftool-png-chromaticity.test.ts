import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool exposes PNG chromaticity coordinates through shell execution", async t => {
  const fs = createMemoryFuseFileSystem();
  // One-pixel interlaced RGBA PNG with standard sRGB chromaticities.
  await writeFuseFile(fs, "/color.png", new Uint8Array(Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000016812f41f000000206348524d00007a26000080840000fa00000080e8000075300000ea6000003a98000017709cba513c0000000b49444154789c6360000200000500017a5eab3f0000000049454e44ae426082", "hex")));
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("exiftool -j -WhitePointX -BlueY color.png");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "color.png", WhitePointX: 0.3127, BlueY: 0.06 }]);
  const numeric = await shell.exec('x=$(exiftool -n -s3 -RedX color.png); exiftool -p "$x" color.png');
  assert.equal(numeric.exitCode, 0, numeric.stderr);
  assert.equal(numeric.stdout, "0.64\n");
});
