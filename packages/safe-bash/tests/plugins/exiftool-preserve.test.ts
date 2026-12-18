import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool preserves mtime directly and through command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000b744558745469746c650048656c6c6fcdcfc0cf0000000a74455874417574686f72004164619d950bf40000000b49444154789c6360000200000500017a5eab3f0000000049454e44ae426082", "hex");
  const mtimeNs = 1600000000123456789n;
  await writeFuseFile(fs, "/a.png", png);
  await setattrFusePath(fs, "/a.png", { mtimeNs });
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const command of [
    "exiftool -P -Title=New a.png",
    'value=$(exiftool -preserve -Title=Next a.png); exiftool -p "$value" a.png',
  ]) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "    1 image files updated\n");
    assert.equal(result.stderr, "");
    assert.equal((await statFusePath(fs, "/a.png")).mtimeNs, mtimeNs);
  }
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/a.png_original")), png);
  const value = await shell.exec("exiftool -s3 -Title a.png");
  assert.equal(value.exitCode, 0, value.stderr);
  assert.equal(value.stdout, "Next\n");
});
