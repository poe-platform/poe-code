import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { lsCommands } from "../../src/commands/ls/index.js";

test("bundled ls filters quoted patterns and follows only selected operand links", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/data");
  for (const name of ["keep", "skip.tmp", ".hidden"]) await writeFuseFile(fs, `/data/${name}`, new Uint8Array());
  await symlinkFusePath(fs, "keep", "/data/inner-link");
  await symlinkFusePath(fs, "data", "/link");
  const shell = new Shell({ fs }).use(lsCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("ls -HF --ignore='*.tmp' --hide=keep /link");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "inner-link@\n");
  const hidden = await shell.exec("ls -A --hide='*' -I '*.tmp' /data");
  assert.equal(hidden.exitCode, 0, hidden.stderr);
  assert.equal(hidden.stderr, "");
  assert.equal(hidden.stdout, ".hidden\ninner-link\nkeep\n");
  const directory = await shell.exec("ls -dF --dereference-command-line-symlink-to-dir /link /data/inner-link");
  assert.equal(directory.exitCode, 0, directory.stderr);
  assert.equal(directory.stderr, "");
  assert.equal(directory.stdout, "/data/inner-link@\n/link/\n");
});
