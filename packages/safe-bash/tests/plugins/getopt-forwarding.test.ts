import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell-entry.js";
import { evalSyncGetopt, getoptCommands } from "../../src/commands/getopt/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";

test("getopt command substitution forwards W; options and preserves failure status", async () => {
  assert.equal(evalSyncGetopt(["-o", "W;", "-l", "alpha", "--", "-W", "alpha"], {}), undefined);
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(getoptCommands()).use(printfCommands());
  try {
    for (const [parameters, exitCode, stdout, stderr] of [
      ["-W alpha", 0, " --alpha --\n", ""],
      ["-W", 1, " --\n", "getopt: option requires an argument -- 'W'\n"],
    ] as const) {
      const result = await shell.exec(`parsed=$(getopt -o 'W;' -l alpha -- ${parameters}); status=$?; printf '%s\\n' "$parsed"; exit "$status"`);
      assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, { exitCode, stdout, stderr });
    }
  } finally { await shell.dispose(); }
});
