import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell-entry.js";
import { getconfCommands } from "../../src/commands/getconf/index.js";

test("bundled getconf preserves shell operand byte lengths", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(getconfCommands({
    limits: { maxArgumentBytes: 1 },
  }));
  t.after(() => shell.dispose());
  const raw = await shell.exec("getconf $'\\xff'");
  assert.equal(raw.exitCode, 2);
  assert.equal(raw.stdout, "");
  assert.equal(raw.stderr, "getconf: Unrecognized variable `�'\n");
  const utf8 = await shell.exec("getconf '�'");
  assert.equal(utf8.exitCode, 1);
  assert.equal(utf8.stdout, "");
  assert.equal(utf8.stderr, "getconf: argument budget exceeded\n");
});

test("bundled getconf cannot select a configured UTF-8 name through lossy decoding", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(getconfCommands({
    variables: { "�": "configured" },
  }));
  t.after(() => shell.dispose());
  const raw = await shell.exec("getconf $'\\xff'");
  assert.equal(raw.exitCode, 2);
  assert.equal(raw.stdout, "");
  const utf8 = await shell.exec("getconf '�'");
  assert.equal(utf8.exitCode, 0);
  assert.equal(utf8.stdout, "configured\n");
  assert.equal(utf8.stderr, "");
});
