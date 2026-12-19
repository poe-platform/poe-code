import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool reads PNG background samples directly and in command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.png", Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c48900000006624b47440001000200035eae171b0000000b49444154789c6360000200000500017a5eab3f0000000049454e44ae426082", "hex"));
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const script of [
    "exiftool -s3 -BackgroundColor /image.png",
    'value=$(exiftool -n -s3 -BackgroundColor /image.png); exiftool -p "$value" /image.png',
  ]) {
    const result = await shell.exec(script);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "1 2 3\n");
    assert.equal(result.stderr, "");
  }
});
