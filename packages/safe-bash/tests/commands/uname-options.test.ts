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
  assert.equal(stopped.stderr, "uname: extra operand 'extra'\nTry 'uname --help' for more information.\n");
});

test("bundled uname reports GNU diagnostics and documentation", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(unameCommands());
  t.after(() => shell.dispose());
  const invalid = await shell.exec("uname --machine=x");
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "");
  assert.equal(invalid.stderr, "uname: option '--machine' doesn't allow an argument\nTry 'uname --help' for more information.\n");
  const machine = await shell.exec("uname --machine");
  assert.equal(machine.exitCode, 0);
  assert.equal(machine.stdout, "x86_64\n");
  assert.equal(machine.stderr, "");
  const help = await shell.exec("uname --help");
  assert.equal(help.exitCode, 0);
  assert.equal(help.stderr, "");
  assert.ok(help.stdout.includes("Full documentation <https://www.gnu.org/software/coreutils/uname>\n"));
});
