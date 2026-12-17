import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/shell.js";

test("published unalias diagnoses grouped invalid flags without clearing session aliases", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  const session = shell.createSession();
  context.after(() => session.dispose());

  const defined = await session.exec("alias keep='echo kept'");
  assert.deepEqual([defined.stdout, defined.stderr, defined.exitCode], ["", "", 0]);
  const invalid = await session.exec("unalias -ax");
  assert.deepEqual([invalid.stdout, invalid.stderr, invalid.exitCode], [
    "", "unalias: -x: invalid option\nunalias: usage: unalias [-a] name [name ...]\n", 2,
  ]);
  assert.equal((await session.exec("alias")).stdout, "alias keep='echo kept'\n");
  const removed = await session.exec("unalias keep");
  assert.deepEqual([removed.stdout, removed.stderr, removed.exitCode], ["", "", 0]);
  assert.equal((await session.exec("alias")).stdout, "");
});
