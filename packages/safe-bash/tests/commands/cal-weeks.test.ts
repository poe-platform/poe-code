import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCalCommands } from "../../src/commands/cal/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled ncal labels a Sunday-ending month in execution and substitution", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry(createCalCommands()) });
  try {
    const command = "LC_ALL=C TZ=UTC ncal -h -w 1 2021";
    const direct = await shell.exec(command);
    assert.equal(direct.exitCode, 0);
    assert.equal(direct.stderr, "");
    assert.equal(direct.stdout.split("\n")[8], "   53  1  2  3  4  5");
    const substitution = await shell.exec(`calendar=$(${command})`, { onState() {} });
    assert.equal(substitution.exitCode, 0);
    assert.equal(substitution.stderr, "");
    assert.equal(substitution.stdout, "");
    assert.ok(substitution.state?.variables);
    assert.equal(substitution.state?.variables.calendar, direct.stdout.slice(0, -1));
  } finally {
    await shell.dispose();
  }
});

test("bundled cal renders selected weeks and rejects invalid weeks in substitution", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry(createCalCommands()) });
  try {
    const direct = await shell.exec("LC_ALL=C cal --week=20 2021");
    assert.equal(direct.exitCode, 0);
    assert.equal(direct.stderr, "");
    assert.ok(direct.stdout.includes("May 2021"));
    assert.ok(direct.stdout.includes("20  9 10 11 12 13 14 15"));
    const substitution = await shell.exec('calendar=$(LC_ALL=C cal --week=20 2021)', { onState() {} });
    assert.equal(substitution.exitCode, 0);
    assert.equal(substitution.stderr, "");
    assert.equal(substitution.stdout, "");
    assert.ok(substitution?.state?.variables);
    assert.equal(substitution.state?.variables.calendar, direct.stdout.slice(0, -1));

    const invalid = await shell.exec("cal --week=99 2021");
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.ok(invalid.stderr.includes("week"));
    const failed = await shell.exec('calendar=$(cal --week=99 2021)', { onState() {} });
    assert.equal(failed.exitCode, 1);
    assert.equal(failed.stderr, invalid.stderr);
    assert.equal(failed.stdout, "");
    assert.ok(failed?.state?.variables);
    assert.equal(failed.state?.variables.calendar, "");
  } finally {
    await shell.dispose();
  }
});
