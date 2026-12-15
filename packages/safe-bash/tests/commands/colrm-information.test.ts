import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { colrmCommands } from "../../src/commands/colrm/index.js";

test("bundled colrm exits at its first help or version option", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(colrmCommands());
  t.after(() => shell.dispose());
  const help = await shell.exec("colrm --help --bad");
  assert.equal(help.exitCode, 0);
  assert.equal(help.stderr, "");
  assert.ok(help.stdout.startsWith("Usage: colrm "));
  const version = await shell.exec("colrm --version --help");
  assert.equal(version.exitCode, 0);
  assert.equal(version.stderr, "");
  assert.equal(version.stdout, "colrm (safe-bash virtual implementation)\n");
  const filtered = await shell.exec("colrm 2 4", { stdin: "abcdef\n" });
  assert.equal(filtered.exitCode, 0);
  assert.equal(filtered.stderr, "");
  assert.equal(filtered.stdout, "aef\n");
});
