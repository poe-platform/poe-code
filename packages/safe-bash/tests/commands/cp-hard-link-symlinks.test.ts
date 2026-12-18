import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { cpCommands } from "../../src/commands/cp/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled cp recursively hard-links symlink referents by default", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(cpCommands());
  try {
    await mkdirFusePath(fs, "/source");
    await writeFuseFile(fs, "/referent", Uint8Array.of(1));
    await symlinkFusePath(fs, "/referent", "/source/link");
    const result = await shell.exec("cp -Rl /source /copy");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const copied = await statFusePath(fs, "/copy/link", { followFinal: false });
    assert.equal(copied.type, "file");
    assert.equal(copied.ino, (await statFusePath(fs, "/referent")).ino);
  } finally { await shell.dispose(); }
});
