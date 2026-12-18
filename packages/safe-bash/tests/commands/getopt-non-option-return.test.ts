import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell-entry.js";
import { evalSyncGetopt, getoptCommands } from "../../src/commands/getopt/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";

test("bundled getopt normalizes the non-option return byte in command substitution", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(getoptCommands()).use(printfCommands());
  t.after(() => shell.dispose());

  assert.equal(evalSyncGetopt(["-o", "\x01", "--", "-\x01"], {}), undefined);

  const result = await shell.exec('parsed=$(getopt -o "\x01" -- "-\x01"); status=$?; printf "%s:%s\\n" "$status" "$parsed"; exit "$status"');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "0: '' --\n");
  assert.equal(result.stderr, "");
});
