import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell-entry.js";
import { evalSyncGetopt, getoptCommands } from "../../src/commands/getopt/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";

test("bundled getopt omits ordering-prefix arguments through command substitution", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(getoptCommands()).use(printfCommands());
  t.after(() => shell.dispose());

  assert.equal(evalSyncGetopt(["-o", "+a+:", "--", "-+", "value"], {}), " -+ --");

  const result = await shell.exec('parsed=$(getopt -o "+a+:" -- -+ value); printf "%s\\n" "$parsed"');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, " -+ --\n");
  assert.equal(result.stderr, "");
});
