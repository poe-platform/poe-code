import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool displays signed exposure compensation and preserves numeric reads", async t => {
  // Big-endian EXIF signed rational ExposureCompensation = -1/3.
  const bytes = new Uint8Array(Buffer.from("ffd8ffe1003c4578696600004d4d002a00000008000187690004000000010000001a0000000000019204000a000000010000002c00000000ffffffff00000003ffd9", "hex"));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/photo.jpg", bytes);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("exiftool -s3 -ExposureCompensation photo.jpg && exiftool -s3 -n -ExposureCompensation photo.jpg && exiftool -s3 -ExposureCompensation# photo.jpg");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "-1/3\n-0.3333333333\n-0.3333333333\n");
  assert.deepEqual(await readFuseFile(fs, "/photo.jpg"), bytes);
});
