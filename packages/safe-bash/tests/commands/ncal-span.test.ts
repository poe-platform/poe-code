import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCalCommands } from "../../src/commands/cal/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled ncal centers --span and preserves Monday in execution and substitution", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry(createCalCommands()) });
  try {
    const direct = await shell.exec("ncal -M --span -n 3 9 2026");
    assert.equal(direct.exitCode, 0);
    assert.equal(direct.stderr, "");
    assert.deepEqual(direct.stdout.match(/[A-Z][a-z]+ [0-9]+/g), ["August 2026", "September 2026", "October 2026"]);
    assert.ok(direct.stdout.split("\n")[1]!.startsWith("Mo "));
    const substitution = await shell.exec('calendar=$(ncal -M --span -n 3 9 2026)', { onState() {} });
    assert.equal(substitution.exitCode, 0);
    assert.equal(substitution.stderr, "");
    assert.ok(substitution?.state?.variables);
    assert.equal(substitution.state?.variables.calendar, direct.stdout.slice(0, -1));
  } finally {
    await shell.dispose();
  }
});
