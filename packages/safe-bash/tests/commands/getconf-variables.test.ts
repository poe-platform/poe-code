import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, Shell } from "../../src/index.js";
import { getconfCommands } from "../../src/commands/getconf/index.js";

test("bundled getconf rejects inherited names and retains system variables", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(getconfCommands());
  t.after(() => shell.dispose());

  const invalid = await shell.exec("getconf toString");
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "");
  assert.equal(invalid.stderr, "getconf: Unrecognized variable 'toString'\n");

  const valid = await shell.exec("getconf PAGE_SIZE");
  assert.equal(valid.exitCode, 0);
  assert.equal(valid.stdout, "4096\n");
  assert.equal(valid.stderr, "");
});
