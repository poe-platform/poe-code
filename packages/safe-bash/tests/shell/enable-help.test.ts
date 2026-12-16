import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("enable: published help and usage preserve builtin state", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  const session = shell.createSession();
  assert.equal((await session.exec("enable -n cd")).exitCode, 0);
  const help = await session.exec("enable --help");
  assert.equal(help.exitCode, 2);
  assert.equal(help.stderr, "");
  assert.ok(help.stdout.startsWith("enable: enable [-a] [-dnps] [-f filename] [name ...]\n    Enable and disable shell builtins.\n"));
  const invalid = await session.exec("enable -z");
  assert.equal(invalid.exitCode, 2);
  assert.equal(invalid.stdout, "");
  assert.equal(invalid.stderr, "enable: -z: invalid option\nenable: usage: enable [-a] [-dnps] [-f filename] [name ...]\n");
  assert.equal((await session.exec("enable -n")).stdout, "enable -n cd\n");
});
