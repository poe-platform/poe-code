import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zdiffCommands } from "../../src/commands/zdiff/index.js";

test("bundled zdiff accepts GNU display options and rejects ambiguous prefixes", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(zdiffCommands());
  const old = gzipSync("\na\tX\n"), next = gzipSync("\nb\tY\n");
  try {
    await writeFuseFile(fs, "/old.gz", old);
    await writeFuseFile(fs, "/new.gz", next);
    const result = await shell.exec("zdiff --unif --tabs=4 -t --suppress-b --speed -H -Lold -Lnew old.gz new.gz");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "--- old\n+++ new\n@@ -1,2 +1,2 @@\n\n-a   X\n+b   Y\n", ""]);
    const invalid = await shell.exec("zdiff --suppress old.gz new.gz");
    assert.equal(invalid.exitCode, 2);
    assert.equal(invalid.stdout, "");
    assert.match(invalid.stderr, /ambiguous option/u);
    const help = await shell.exec("zdiff --horizon-lines=2 missing.gz");
    assert.equal(help.exitCode, 0);
    assert.match(help.stdout, /^Usage: zdiff /u);
    assert.equal(help.stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/old.gz"), new Uint8Array(old));
    assert.deepEqual(await readFuseFile(fs, "/new.gz"), new Uint8Array(next));
  } finally { await shell.dispose(); }
});
