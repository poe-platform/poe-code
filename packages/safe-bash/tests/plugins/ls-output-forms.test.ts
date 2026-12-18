import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { lsCommands } from "../../src/commands/ls/index.js";

test("bundled ls exposes machine records and Unicode terminal columns", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/d");
  for (const name of ["aaa", "é", "zz", "界"]) await writeFuseFile(fs, `/d/${name}`, new Uint8Array());
  const shell = new Shell({ fs, env: { LC_ALL: "C.UTF-8" } }).use(lsCommands());
  t.after(() => shell.dispose());
  for (const [command, expected] of [
    ["ls --zero /d", "aaa\0é\0zz\0界\0"],
    ["ls -C -w9 -T0 /d", "aaa  zz\né    界\n"],
  ]) {
    const result = await shell.exec(command!);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  }
});

test("bundled ls exposes control hiding, editor offsets and virtual file hyperlinks", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/d");
  await writeFuseFile(fs, "/d/a\tb", new Uint8Array());
  const shell = new Shell({ fs, env: { LC_ALL: "C.UTF-8" } }).use(lsCommands());
  t.after(() => shell.dispose());
  const hidden = await shell.exec("ls -q /d");
  assert.equal(hidden.exitCode, 0, hidden.stderr);
  assert.equal(hidden.stdout, "a?b\n");
  const link = await shell.exec("ls -q --hyperlink=always /d");
  assert.equal(link.exitCode, 0, link.stderr);
  assert.equal(link.stdout, "\x1b]8;;file:///d/a%09b\x07a?b\x1b]8;;\x07\n");
  const editor = await shell.exec("ls -lDq --time-style=+X /d");
  assert.equal(editor.exitCode, 0, editor.stderr);
  const positions = editor.stdout.split("\n").find(line => line.startsWith("//DIRED//"))!.split(" ").slice(1).map(Number);
  assert.equal(Buffer.from(editor.stdout).subarray(positions[0], positions[1]).toString(), "a?b");
});
