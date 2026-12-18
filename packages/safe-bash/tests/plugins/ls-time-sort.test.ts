import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, setattrFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { lsCommands } from "../../src/commands/ls/index.js";

test("bundled ls preserves explicit name sorting with access timestamps", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/d");
  for (const [name, time] of [["a", 1n], ["z", 2n]] as const) {
    await writeFuseFile(fs, `/d/${name}`, new Uint8Array());
    await setattrFusePath(fs, `/d/${name}`, { atimeNs: time * 1000000000n });
  }
  const shell = new Shell({ fs }).use(lsCommands());
  t.after(() => shell.dispose());
  for (const [command, stdout] of [
    ["ls -u --sort=name /d", "a\nz\n"],
    ["ls --sort=name -u /d", "a\nz\n"],
    ["ls -u /d", "z\na\n"],
  ] as const) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout, command);
  }
});

test("bundled ls sorts explicit modification times and respects an explicit name sort", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/d");
  for (const [name, seconds] of [["a", 1], ["z", 2]] as const) {
    await writeFuseFile(fs, `/d/${name}`, new Uint8Array());
    await setattrFusePath(fs, `/d/${name}`, { mtimeNs: BigInt(seconds) * 1000000000n });
  }
  const shell = new Shell({ fs, env: { LC_ALL: "C" } }).use(lsCommands());
  t.after(() => shell.dispose());
  for (const [command, stdout] of [
    ["ls --time=mtime /d", "z\na\n"],
    ["ls --time=modification --sort=name /d", "a\nz\n"],
  ] as const) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout);
  }
});
