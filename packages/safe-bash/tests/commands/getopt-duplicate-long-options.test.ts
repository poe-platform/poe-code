import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell-entry.js";
import { evalSyncGetopt, getoptCommands } from "../../src/commands/getopt/index.js";

test("bundled getopt preserves ambiguity for duplicate long declarations", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(getoptCommands());
  t.after(() => shell.dispose());

  const result = await shell.exec('getopt -o "" -l alpha,alpha -- --al');
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, " --\n");
  assert.equal(result.stderr, "getopt: option '--al' is ambiguous; possibilities: '--alpha' '--alpha'\n");
  assert.equal(evalSyncGetopt(["-o", "", "-l", "alpha,alpha", "--", "--al"], {}), undefined);
});
