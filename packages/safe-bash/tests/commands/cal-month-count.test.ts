import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCalCommands } from "../../src/commands/cal/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled cal rejects nondecimal month counts in execution and substitution", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry(createCalCommands()) });
  try {
    const invalid = await shell.exec("cal -n 1e1 9 2026");
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.equal(invalid.stderr, "cal: invalid month count '1e1'\n");
    const substitution = await shell.exec('calendar=$(cal --months=0x2 9 2026)', { onState() {} });
    assert.equal(substitution.exitCode, 1);
    assert.equal(substitution.stdout, "");
    assert.equal(substitution.stderr, "cal: invalid month count '0x2'\n");
    assert.ok(substitution?.state?.variables);
    assert.equal(substitution.state?.variables.calendar, "");

    const valid = await shell.exec("cal -n2 9 2026");
    assert.equal(valid.exitCode, 0);
    assert.equal(valid.stderr, "");
    assert.ok(valid.stdout.includes("September 2026"));
    assert.ok(valid.stdout.includes("October 2026"));
    assert.ok(!valid.stdout.includes("November"));
  } finally {
    await shell.dispose();
  }
});
