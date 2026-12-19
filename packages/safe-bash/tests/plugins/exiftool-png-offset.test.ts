import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool retains PNG image-offset units in numeric output", async t => {
  const fs = createMemoryFuseFileSystem();
  const bytes = new Uint8Array(Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010804000000b51c0c02000000096f464673000000110000005b013ce8d3f90000000b4944415478da63fcff1f0003030200efa2a75b0000000049454e44ae426082", "hex"));
  await writeFuseFile(fs, "/image.png", bytes);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("exiftool -n -s3 -ImageOffset /image.png");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "17, 91 (microns)\n");
});
