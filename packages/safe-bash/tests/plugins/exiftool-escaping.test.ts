import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool escapes values directly and in command substitutions", async t => {
  const fs = createMemoryFuseFileSystem();
  const png = new Uint8Array(Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000c744558745469746c65004126423c433e35490c850000000b49444154789c6360000200000500017a5eab3f0000000049454e44ae426082", "hex"));
  await writeFuseFile(fs, "/a.png", png);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const script of ["exiftool -E -s3 -Title a.png", 'value=$(exiftool -ex -s3 -Title a.png); exiftool -p "$value" a.png']) {
    const result = await shell.exec(script);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "A&amp;B&lt;C&gt;\n");
    assert.equal(result.stderr, "");
  }
  assert.deepEqual(await readFuseFile(fs, "/a.png"), png);
  const written = await shell.exec("exiftool -ec '-Title=Line\\nPath\\\\end' -overwrite_original a.png");
  assert.equal(written.exitCode, 0, written.stderr);
  const result = await shell.exec("exiftool -ec -s3 -Title a.png");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "Line\\nPath\\\\end\n");
  assert.equal(result.stderr, "");
});
