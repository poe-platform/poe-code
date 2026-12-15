import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { colCommands } from "../../src/commands/col/index.js";

test("bundled col rejects conflicting tab modes and preserves expansion", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(colCommands());
  t.after(() => shell.dispose());
  const conflict = await shell.exec("col -hx", { stdin: "a\tZ\n" });
  assert.equal(conflict.exitCode, 1);
  assert.equal(conflict.stdout, "");
  assert.equal(conflict.stderr, "col: mutually exclusive arguments: --tabs --spaces\n");
  const expanded = await shell.exec("col -x", { stdin: "a\tZ\n" });
  assert.equal(expanded.exitCode, 0);
  assert.equal(expanded.stdout, "a       Z\n");
  assert.equal(expanded.stderr, "");
});

test("bundled col exits on help or version before later invalid options", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(colCommands());
  t.after(() => shell.dispose());
  const help = await shell.exec("col --help --bad");
  assert.equal(help.exitCode, 0);
  assert.equal(help.stderr, "");
  assert.ok(help.stdout.startsWith("\nUsage:\n col [options]\n"));
  const version = await shell.exec("col -VH --bad");
  assert.equal(version.exitCode, 0);
  assert.equal(version.stderr, "");
  assert.equal(version.stdout, "col from util-linux 2.39.3\n");
});
