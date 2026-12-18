import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell-entry.js";
import { evalSyncGetopt, getoptCommands } from "../../src/commands/getopt/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";

test("bundled getopt preserves UTF-8 short-option bytes through command substitution", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(getoptCommands()).use(printfCommands());
  t.after(() => shell.dispose());

  assert.equal(evalSyncGetopt(["-o", "é", "--", "-é"], {}), undefined);

  const result = await shell.exec('parsed=$(getopt -o "é" -- "-é"); printf "%s\\n" "$parsed"');
  assert.equal(result.exitCode, 0);
  assert.equal(Buffer.from(result.stdoutBytes).toString("hex"), "202dc3202da9202d2d0a");
  assert.equal(result.stderr, "");
});
