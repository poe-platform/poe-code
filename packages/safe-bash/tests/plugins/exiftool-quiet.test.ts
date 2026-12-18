import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool quiet writes keep backups and expose metadata and errors", async t => {
  const fs = createMemoryFuseFileSystem();
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000b744558745469746c650048656c6c6fcdcfc0cf0000000a74455874417574686f72004164619d950bf40000000b49444154789c6360000200000500017a5eab3f0000000049454e44ae426082", "hex");
  await writeFuseFile(fs, "/a.png", png);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const edited = await shell.exec("exiftool -q -Title=New a.png");
  assert.equal(edited.exitCode, 0, edited.stderr);
  assert.equal(edited.stdout, "");
  assert.equal(edited.stderr, "");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/a.png_original")), png);
  const value = await shell.exec('value=$(exiftool -q -s3 -Title a.png); exiftool -q "-Title=$value" a.png; exiftool -q -s3 -Title a.png');
  assert.equal(value.exitCode, 0, value.stderr);
  assert.equal(value.stdout, "New\n");
  assert.equal(value.stderr, "");
  const error = await shell.exec("exiftool -q -q missing.png");
  assert.equal(error.exitCode, 1);
  assert.equal(error.stdout, "");
  assert.equal(error.stderr, "Error: File not found - missing.png\n");
});
