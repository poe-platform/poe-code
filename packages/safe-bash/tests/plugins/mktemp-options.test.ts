import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { mktempCommands } from "../../src/commands/mktemp/index.js";

test("the published mktemp plugin accepts directory prefixes and the version alias", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(mktempCommands());
  try {
    const version = await shell.exec("mktemp -V");
    assert.equal(version.exitCode, 0, version.stderr);
    assert.equal(version.stdout, "mktemp (safe-bash virtual implementation)\n");
    assert.equal(version.stderr, "");
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
    const directory = await shell.exec("mktemp --dir /item.XXX");
    assert.equal(directory.exitCode, 0, directory.stderr);
    assert.equal(directory.stderr, "");
    const stat = await statFusePath(fs, directory.stdout.trim());
    assert.equal(stat.type, "directory");
    assert.equal(stat.mode! & 0o777, 0o700);
    const ambiguous = await shell.exec("mktemp --d /item.XXX");
    assert.equal(ambiguous.exitCode, 1);
    assert.equal(ambiguous.stdout, "");
    assert.match(ambiguous.stderr, /ambiguous/);
  } finally { await shell.dispose(); }
});
