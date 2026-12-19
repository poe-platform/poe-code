import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool reads significant channel depths directly and in command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.png", Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489000000047342495408070605976672860000000b49444154789c6360000200000500017a5eab3f0000000049454e44ae426082", "hex"));
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const script of [
    "exiftool -s3 -SignificantBits /image.png",
    'value=$(exiftool -s3 -n -SignificantBits /image.png); exiftool -p "$value" /image.png',
  ]) {
    const result = await shell.exec(script);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "8 7 6 5\n");
    assert.equal(result.stderr, "");
  }
});
