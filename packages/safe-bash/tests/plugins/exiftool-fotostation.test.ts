import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool exposes FotoStation IPTC through the shell", async t => {
  const bytes = new Uint8Array([255, 216, 255, 217,
    0x1c, 2, 5, 0, 4, 66, 108, 117, 101,
    0, 1, 0, 0, 0, 19, 0xa1, 0xb2, 0xc3, 0xd4]);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/news.jpg", bytes);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("exiftool -G1 -s -ObjectName /news.jpg");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "[IPTC2]         ObjectName                      : Blue\n");
  assert.equal(result.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/news.jpg"), bytes);
});
