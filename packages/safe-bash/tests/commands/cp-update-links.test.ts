import assert from "node:assert/strict";
import test from "node:test";
import { linkFusePath, mkdirFusePath, readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { cpCommands } from "../../src/commands/cp/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled cp preserves hard links over update timestamp skips", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(cpCommands());
  const contents = new TextEncoder().encode("source");
  try {
    await mkdirFusePath(fs, "/s");
    await mkdirFusePath(fs, "/d");
    await writeFuseFile(fs, "/s/a", contents);
    await linkFusePath(fs, "/s/a", "/s/b");
    await setattrFusePath(fs, "/s/a", { mtimeNs: 1n });
    await writeFuseFile(fs, "/d/b", new TextEncoder().encode("newer"));
    await setattrFusePath(fs, "/d/b", { mtimeNs: 2n });
    const result = await shell.exec("cp -RTu --preserve=links /s /d");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal((await statFusePath(fs, "/d/a")).ino, (await statFusePath(fs, "/d/b")).ino);
    assert.deepEqual(await readFuseFile(fs, "/d/b"), contents);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
