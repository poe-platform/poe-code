import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { unameCommands } from "../../src/commands/uname/index.js";

test("bundled uname parses options after operands", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(unameCommands());
  t.after(() => shell.dispose());
  const help = await shell.exec("uname --help");
  assert.equal(help.exitCode, 0);
  assert.equal(help.stderr, "");
  assert.ok(help.stdout.startsWith("Usage: uname"));
  assert.deepEqual(await shell.exec("uname extra --help"), help);
  const stopped = await shell.exec("uname extra -- --help");
  assert.equal(stopped.exitCode, 1);
  assert.equal(stopped.stdout, "");
  assert.equal(stopped.stderr, "uname: extra operand 'extra'\n");
});
