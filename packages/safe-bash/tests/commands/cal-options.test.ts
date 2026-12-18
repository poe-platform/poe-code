import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCalCommands } from "../../src/commands/cal/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled cal preserves option semantics through direct execution and substitution", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry(createCalCommands()) });
  try {
    const direct = await shell.exec("cal -m 9 2026");
    assert.equal(direct.exitCode, 0);
    assert.equal(direct.stderr, "");
    assert.equal(direct.stdout.split("\n")[1]?.trimEnd(), "Mo Tu We Th Fr Sa Su");
    const substitution = await shell.exec('calendar=$(cal -m 9 2026)', { onState() {} });
    assert.equal(substitution.exitCode, 0);
    assert.equal(substitution.stderr, "");
    assert.equal(substitution.stdout, "");
    assert.ok(substitution?.state?.variables);
    assert.equal(substitution.state?.variables.calendar, direct.stdout.slice(0, -1));

    const vertical = await shell.exec("cal -v -Y -c 2 9 2026");
    assert.equal(vertical.exitCode, 0);
    assert.equal(vertical.stderr, "");
    assert.equal(vertical.stdout.split("\n").filter(line => line.startsWith("Su ")).length, 6);
    assert.ok(vertical.stdout.includes("August 2027"));
    const invalid = await shell.exec("cal --columns=invalid 9 2026");
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.ok(invalid.stderr.includes("column count"));

    const conflict = await shell.exec("cal -y -n 2 9 2026");
    assert.equal(conflict.exitCode, 1);
    assert.equal(conflict.stdout, "");
    assert.ok(conflict.stderr.includes("mutually exclusive"));
    const conflictSubstitution = await shell.exec('calendar=$(cal --months=2 --year 9 2026)', { onState() {} });
    assert.equal(conflictSubstitution.exitCode, 1);
    assert.equal(conflictSubstitution.stdout, "");
    assert.equal(conflictSubstitution.stderr, conflict.stderr);
    assert.ok(conflictSubstitution?.state?.variables);
    assert.equal(conflictSubstitution.state?.variables.calendar, "");
  } finally {
    await shell.dispose();
  }
});

test("bundled cal exposes Easter, highlighting and BSD conflicts through shell execution", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry(createCalCommands()) });
  try {
    const easter = await shell.exec("ncal -e 2026");
    assert.equal(easter.exitCode, 0);
    assert.equal(easter.stderr, "");
    assert.equal(easter.stdout, "April  5 2026\n");
    const orthodox = await shell.exec('date=$(ncal -o 2026)', { onState() {} });
    assert.equal(orthodox.exitCode, 0);
    assert.equal(orthodox.stderr, "");
    assert.ok(orthodox?.state?.variables);
    assert.equal(orthodox.state?.variables.date, "April 12 2026");

    const colored = await shell.exec("cal --color=always 2 9 2026");
    assert.equal(colored.exitCode, 0);
    assert.equal(colored.stderr, "");
    assert.ok(colored.stdout.includes("\u001b[7m 2\u001b[0m"));
    const substitution = await shell.exec('calendar=$(cal --color=always 2 9 2026)', { onState() {} });
    assert.equal(substitution.exitCode, 0);
    assert.equal(substitution.stderr, "");
    assert.ok(substitution?.state?.variables);
    assert.equal(substitution.state?.variables.calendar, colored.stdout.slice(0, -1));

    const conflict = await shell.exec("ncal -3 -A 2 -y 2026");
    assert.equal(conflict.exitCode, 1);
    assert.equal(conflict.stdout, "");
    assert.ok(conflict.stderr.includes("conflict"));
    const failedSubstitution = await shell.exec('calendar=$(ncal -3 -A 2 -y 2026)', { onState() {} });
    assert.equal(failedSubstitution.exitCode, 1);
    assert.equal(failedSubstitution.stderr, conflict.stderr);
    assert.ok(failedSubstitution?.state?.variables);
    assert.equal(failedSubstitution.state?.variables.calendar, "");
  } finally {
    await shell.dispose();
  }
});

test("bundled cal honors a month count with a year in execution and substitution", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry(createCalCommands()) });
  try {
    const env = { SOURCE_DATE_EPOCH: "1790424000", TZ: "UTC", LC_ALL: "C" };
    const direct = await shell.exec("cal -n 2 2026", { env });
    assert.equal(direct.exitCode, 0);
    assert.equal(direct.stderr, "");
    assert.deepEqual(direct.stdout.match(/[A-Z][a-z]+ [0-9]+/g), ["September 2026", "October 2026"]);
    const substitution = await shell.exec('calendar=$(cal -n 2 2026)', { env, onState() {} });
    assert.equal(substitution.exitCode, 0);
    assert.equal(substitution.stderr, "");
    assert.ok(substitution?.state?.variables);
    assert.equal(substitution.state?.variables.calendar, direct.stdout.slice(0, -1));
  } finally {
    await shell.dispose();
  }
});

test("bundled cal centers even spans in execution and substitution", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry(createCalCommands()) });
  try {
    const direct = await shell.exec("cal -S -n 2 1 2026");
    assert.equal(direct.exitCode, 0);
    assert.equal(direct.stderr, "");
    assert.deepEqual(direct.stdout.match(/[A-Z][a-z]+ [0-9]+/g), ["December 2025", "January 2026"]);
    const substitution = await shell.exec('calendar=$(cal -S -n 2 1 2026)', { onState() {} });
    assert.equal(substitution.exitCode, 0);
    assert.equal(substitution.stderr, "");
    assert.ok(substitution?.state?.variables);
    assert.equal(substitution.state?.variables.calendar, direct.stdout.slice(0, -1));

    const invalid = await shell.exec("cal -S -n 2 1 1");
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.ok(invalid.stderr.includes("year range"));
    const invalidSubstitution = await shell.exec('calendar=$(cal -S -n 2 1 1)', { onState() {} });
    assert.equal(invalidSubstitution.exitCode, 1);
    assert.equal(invalidSubstitution.stderr, invalid.stderr);
    assert.ok(invalidSubstitution?.state?.variables);
    assert.equal(invalidSubstitution.state?.variables.calendar, "");
  } finally {
    await shell.dispose();
  }
});
