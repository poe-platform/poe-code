import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCalCommands } from "../../src/commands/cal/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled calendar date operands work in execution and substitution", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry(createCalCommands()) });
  try {
    const epoch = Date.parse("2026-08-31T23:30:00Z") / 1000;
    for (const [command, title] of [["cal August", "August 2026"], ["cal tomorrow", "September 2026"], ["ncal -m 8f", "August 2027"]] as const) {
      const env = { SOURCE_DATE_EPOCH: String(epoch), TZ: "UTC" };
      const direct = await shell.exec(command, { env });
      assert.equal(direct.exitCode, 0);
      assert.equal(direct.stderr, "");
      assert.ok(direct.stdout.includes(title));
      const substitution = await shell.exec(`calendar=$(${command})`, { env, onState() {} });
      assert.equal(substitution.exitCode, 0);
      assert.equal(substitution.stderr, "");
      assert.equal(substitution.stdout, "");
      assert.ok(substitution?.state?.variables);
      assert.equal(substitution.state?.variables.calendar, direct.stdout.slice(0, -1));
    }
    const invalid = await shell.exec("cal not-a-date");
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.notEqual(invalid.stderr, "");
  } finally {
    await shell.dispose();
  }
});
