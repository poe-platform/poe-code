import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool reads PNG physical density and preserves it during Title edits", async t => {
  const fs = createMemoryFuseFileSystem();
  // Recorded ExifTool 13.59: PixelsPerUnitX=1000, PixelsPerUnitY=2000, PixelUnits=meters (1).
  const png = new Uint8Array(Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000970485973000003e8000007d001a5ed464c0000000b49444154789c6360000200000500017a5eab3f0000000049454e44ae426082", "hex"));
  await writeFuseFile(fs, "/density.png", png);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const [command, expected] of [
    ["exiftool -s3 -PixelsPerUnitX -PixelsPerUnitY -PixelUnits density.png", "1000\n2000\nmeters\n"],
    ["exiftool -n -s3 -PixelUnits density.png", "1\n"],
    ['unit=$(exiftool -s3 -PixelUnits# density.png); exiftool -p "$unit" density.png', "1\n"],
  ] as const) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  }
  const edited = await shell.exec("exiftool -overwrite_original -Title=new density.png");
  assert.equal(edited.exitCode, 0, edited.stderr);
  assert.deepEqual((await readFuseFile(fs, "/density.png")).subarray(33, 54), png.subarray(33, 54));
});
