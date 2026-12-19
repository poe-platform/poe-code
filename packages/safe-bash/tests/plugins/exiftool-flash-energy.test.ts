import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool reads the alternate FlashEnergy tag", async t => {
  // Big-endian EXIF unsigned rational 0x920b FlashEnergy = 1/8.
  const bytes = new Uint8Array(Buffer.from("ffd8ffe1003c4578696600004d4d002a00000008000187690004000000010000001a000000000001920b0005000000010000002c000000000000000100000008ffd9", "hex"));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/photo.jpg", bytes);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("exiftool -s3 -FlashEnergy photo.jpg && exiftool -s3 -n -FlashEnergy photo.jpg && exiftool -s3 -FlashEnergy# photo.jpg");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "0.125\n0.125\n0.125\n");
  assert.deepEqual(await readFuseFile(fs, "/photo.jpg"), bytes);
});
