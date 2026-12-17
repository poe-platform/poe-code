import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { unexpandCommands } from "../../src/commands/unexpand/index.js";

test("bundled unexpand receives POSIXLY_CORRECT from shell assignments", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(unexpandCommands());
  t.after(() => shell.dispose());
  const posix = await shell.exec("POSIXLY_CORRECT= unexpand - -a", { stdin: "        a       b\n" });
  assert.equal(posix.exitCode, 1);
  assert.equal(posix.stdout, "\ta       b\n");
  assert.ok(posix.stderr.includes("-a"), posix.stderr);
  assert.ok(posix.stderr.toLowerCase().includes("no such file or directory"), posix.stderr);
  const normal = await shell.exec("unexpand - -a", { stdin: "        a       b\n" });
  assert.equal(normal.exitCode, 0);
  assert.equal(normal.stdout, "\ta\tb\n");
  assert.equal(normal.stderr, "");
});
