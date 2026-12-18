import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { cpCommands } from "../../src/commands/cp/index.js";

test("published cp creates an independent backup when forced onto the same file", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(cpCommands());
  const contents = new TextEncoder().encode("keep");
  try {
    await writeFuseFile(fs, "/s", contents);
    const result = await shell.exec("cp -fb /s /s");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/s"), contents);
    assert.deepEqual(await readFuseFile(fs, "/s~"), contents);
    assert.notEqual((await statFusePath(fs, "/s")).ino, (await statFusePath(fs, "/s~")).ino);
    const ordinary = await shell.exec("cp /s /s");
    assert.equal(ordinary.exitCode, 1);
    assert.match(ordinary.stderr, /are the same file/);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
