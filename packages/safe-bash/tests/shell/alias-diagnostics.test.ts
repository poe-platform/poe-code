import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/shell.js";

test("alias builtin forwards published help and diagnostics without changing session aliases", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  const session = shell.createSession();
  context.after(() => session.dispose());
  assert.equal((await session.exec("alias known='echo known'")).exitCode, 0);

  const help = await session.exec("alias --help");
  assert.equal(help.exitCode, 2);
  assert.equal(help.stderr, "");
  assert.ok(help.stdout.startsWith("alias: alias [-p] [name[=value] ... ]\n    Define or display aliases.\n"));

  const invalid = await session.exec("alias -x new=value");
  assert.deepEqual([invalid.stdout, invalid.stderr, invalid.exitCode], ["",
    "alias: -x: invalid option\nalias: usage: alias [-p] [name[=value] ... ]\n", 2]);
  const names = await session.exec("alias 'bad name=value' '=value' known");
  assert.deepEqual([names.stdout, names.stderr, names.exitCode], ["alias known='echo known'\n",
    "alias: `bad name': invalid alias name\nalias: =value: not found\n", 1]);
  const listing = await session.exec("alias");
  assert.deepEqual([listing.stdout, listing.stderr, listing.exitCode], ["alias known='echo known'\n", "", 0]);
});
