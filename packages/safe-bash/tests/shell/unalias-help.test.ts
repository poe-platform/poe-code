import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/shell.js";

test("unalias builtin help preserves the session alias table", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  const session = shell.createSession();
  context.after(() => session.dispose());

  const defined = await session.exec("alias keep='echo kept'; alias -- --help='echo literal'");
  assert.deepEqual([defined.stdout, defined.stderr, defined.exitCode], ["", "", 0]);
  const before = await session.exec("alias");
  const help = await session.exec("unalias -a --help");
  assert.equal(help.exitCode, 2);
  assert.equal(help.stderr, "");
  assert.ok(help.stdout.startsWith("unalias: unalias [-a] name [name ...]\n"));
  assert.equal((await session.exec("alias")).stdout, before.stdout);
  const removed = await session.exec("unalias -- --help");
  assert.deepEqual([removed.stdout, removed.stderr, removed.exitCode], ["", "", 0]);
  assert.equal((await session.exec("alias")).stdout, "alias keep='echo kept'\n");
});
