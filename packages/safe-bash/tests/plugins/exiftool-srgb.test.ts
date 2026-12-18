import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool exposes PNG rendering intent directly and in command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.png", Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489000000017352474201d9c92c7f0000000b49444154789c6360000200000500017a5eab3f0000000049454e44ae426082", "hex"));
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const direct = await shell.exec("exiftool -s3 -SRGBRendering image.png");
  assert.equal(direct.exitCode, 0, direct.stderr);
  assert.equal(direct.stdout, "Relative Colorimetric\n");
  const substitution = await shell.exec('intent=$(exiftool -n -s3 -SRGBRendering image.png); exiftool -p "$intent" image.png');
  assert.equal(substitution.exitCode, 0, substitution.stderr);
  assert.equal(substitution.stdout, "1\n");
});
