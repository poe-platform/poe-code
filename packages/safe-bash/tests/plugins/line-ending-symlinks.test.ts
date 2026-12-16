import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, readlinkFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, lineEndingCommands } from "../../src/index.js";

test("bundled line-ending commands honor file and directory symlinks", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/directory");
  await writeFuseFile(fs, "/directory/target", Buffer.from("a\r\n"));
  await symlinkFusePath(fs, "directory", "/alias");
  await symlinkFusePath(fs, "directory/target", "/link");
  const shell = new Shell({ fs }).use(lineEndingCommands());
  try {
    const result = await shell.exec("dos2unix -q -F link && unix2dos -q -R link && dos2unix -q -n link alias/output");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(await readlinkFusePath(fs, "/alias"), "directory");
    assert.equal((await statFusePath(fs, "/link", { followFinal: false })).type, "file");
    assert.equal(Buffer.from(await readFuseFile(fs, "/directory/target")).toString(), "a\n");
    assert.equal(Buffer.from(await readFuseFile(fs, "/link")).toString(), "a\r\n");
    assert.equal(Buffer.from(await readFuseFile(fs, "/directory/output")).toString(), "a\n");
  } finally { await shell.dispose(); }
});
