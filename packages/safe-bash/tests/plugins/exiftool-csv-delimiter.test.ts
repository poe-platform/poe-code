import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool selects CSV delimiters directly and in command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000b744558745469746c650048656c6c6fcdcfc0cf0000000a74455874417574686f72004164619d950bf40000000b49444154789c6360000200000500017a5eab3f0000000049454e44ae426082", "hex");
  await writeFuseFile(fs, "/a.png", png);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec('exiftool -csv -csvDelim ";" -Title a.png');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "SourceFile;Title\na.png;Hello\n");
  assert.equal(result.stderr, "");
  const substitution = await shell.exec('value=$(exiftool -csv -csvDelim ";" -Title a.png); exiftool -p "$value" a.png');
  assert.equal(substitution.exitCode, 0, substitution.stderr);
  assert.equal(substitution.stdout, result.stdout);
  assert.deepEqual(await readFuseFile(fs, "/a.png"), new Uint8Array(png));
});
