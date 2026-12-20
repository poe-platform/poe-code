import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool names a missing copy source without changing the destination", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const original = new Uint8Array(Buffer.from("89504e470d0a1a0a0000000d4948445200000006000000060103000000da027d0b00000003504c5445ff000019e209370000000249444154789c62a4912b00000009494441546360400000000c00012e2310020000000049454e44ae426082", "hex"));
  await writeFuseFile(fs, "/b.png", original);
  const before = await readFuseDirectory(fs, "/");
  const result = await shell.exec("exiftool -tagsFromFile missing.png b.png");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "File 'missing.png' does not exist for -tagsFromFile option\n");
  assert.deepEqual(await readFuseFile(fs, "/b.png"), original);
  assert.deepEqual(await readFuseDirectory(fs, "/"), before);
});
