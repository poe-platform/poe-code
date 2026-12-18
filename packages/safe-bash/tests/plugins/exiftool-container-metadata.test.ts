import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool reads metadata after the WebP canvas without changing the file", async t => {
  const fs = createMemoryFuseFileSystem();
  const exif = Buffer.from("49492a0008000000010012010300010000000600000000000000", "hex");
  const bytes = Buffer.concat([Buffer.from("524946460000000057454250565038580a00000008000000080000060000455849461a000000", "hex"), exif]);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  await writeFuseFile(fs, "/photo.webp", bytes);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("exiftool -n -s3 -ImageWidth -ImageHeight -Orientation photo.webp");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "9\n7\n6\n");
  const display = await shell.exec("exiftool -s3 -Orientation photo.webp");
  assert.equal(display.exitCode, 0, display.stderr);
  assert.equal(display.stderr, "");
  assert.equal(display.stdout, "Rotate 90 CW\n");
  assert.deepEqual(await readFuseFile(fs, "/photo.webp"), new Uint8Array(bytes));
});
