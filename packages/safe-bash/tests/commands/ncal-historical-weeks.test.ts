import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCalCommands } from "../../src/commands/cal/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled ncal suppresses Julian week cells in execution and substitution", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry(createCalCommands()) });
  try {
    const direct = await shell.exec("ncal -M -j -w 9 1752");
    assert.equal(direct.exitCode, 0);
    assert.equal(direct.stderr, "");
    assert.equal(direct.stdout.split("\n")[8], "        38  39            ");
    const substitution = await shell.exec('calendar=$(ncal -M -j -w 9 1752)', { onState() {} });
    assert.equal(substitution.exitCode, 0);
    assert.equal(substitution.stderr, "");
    assert.equal(substitution.stdout, "");
    assert.ok(substitution?.state?.variables);
    assert.equal(substitution.state?.variables.calendar, direct.stdout.slice(0, -1));
  } finally {
    await shell.dispose();
  }
});
