import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { unexpandCommands } from "../../src/commands/unexpand/index.js";

test("bundled unexpand accepts information prefixes and legacy tab options", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(unexpandCommands());
  t.after(() => shell.dispose());
  const help = await shell.exec("unexpand --help");
  assert.equal(help.exitCode, 0);
  assert.equal(help.stderr, "");
  assert.ok(help.stdout.startsWith("Usage: unexpand "));
  assert.deepEqual(await shell.exec("unexpand --he /missing"), help);
  assert.deepEqual(await shell.exec("unexpand -4 --help /missing"), help);
  const version = await shell.exec("unexpand --vers");
  assert.equal(version.exitCode, 0);
  assert.equal(version.stdout, "unexpand (safe-bash virtual implementation)\n");
  assert.equal(version.stderr, "");
  const converted = await shell.exec("unexpand --tab=4", { stdin: "    text\n" });
  assert.equal(converted.exitCode, 0);
  assert.equal(converted.stdout, "\ttext\n");
  assert.equal(converted.stderr, "");
  const invalid = await shell.exec("unexpand -4x --help");
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "");
  assert.equal(invalid.stderr, "unexpand: invalid option -- 'x'\n");
});
