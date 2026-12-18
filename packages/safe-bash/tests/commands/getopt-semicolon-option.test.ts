import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell-entry.js";
import { evalSyncGetopt, getoptCommands } from "../../src/commands/getopt/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";

test("bundled getopt rejects semicolon options through command substitution", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(getoptCommands()).use(printfCommands());
  t.after(() => shell.dispose());

  assert.equal(evalSyncGetopt(["-o", ";", "--", "-;"], {}), undefined);

  const invalid = await shell.exec('parsed=$(getopt -o "a;" -- "-a;"); status=$?; printf "%s:%s\\n" "$status" "$parsed"; exit "$status"');
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "1: -a --\n");
  assert.equal(invalid.stderr, "getopt: invalid option -- ';'\n");

  const valid = await shell.exec('parsed=$(getopt -o "a;" -- -a); status=$?; printf "%s:%s\\n" "$status" "$parsed"; exit "$status"');
  assert.equal(valid.exitCode, 0);
  assert.equal(valid.stdout, "0: -a --\n");
  assert.equal(valid.stderr, "");
});
