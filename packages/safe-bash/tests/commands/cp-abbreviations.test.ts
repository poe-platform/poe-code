import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { cpCommands } from "../../src/commands/cp/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled cp resolves abbreviated overwrite and backup options", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(cpCommands());
  try {
    await writeFuseFile(fs, "/s", Uint8Array.of(1));
    await writeFuseFile(fs, "/d", Uint8Array.of(2));
    const skipped = await shell.exec("cp -i --no-clob s d");
    assert.equal(skipped.exitCode, 0);
    assert.equal(skipped.stdout, "");
    assert.equal(skipped.stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/d"), Uint8Array.of(2));
    const copied = await shell.exec("cp --back s d");
    assert.equal(copied.exitCode, 0);
    assert.equal(copied.stdout, "");
    assert.equal(copied.stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/d"), Uint8Array.of(1));
    assert.deepEqual(await readFuseFile(fs, "/d~"), Uint8Array.of(2));
  } finally { await shell.dispose(); }
});
