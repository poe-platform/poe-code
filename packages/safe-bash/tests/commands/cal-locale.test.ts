import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCalCommands } from "../../src/commands/cal/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled calendars use virtual locale and TZ in commands and substitutions", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry(createCalCommands()) });
  try {
    for (const [command, env, title] of [
      ["cal März 2026", { LANG: "de_DE.UTF-8" }, "März 2026"],
      ["ncal", { TZ: "America/Los_Angeles", SOURCE_DATE_EPOCH: "1767227400" }, "December 2025"],
    ] as const) {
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
  } finally {
    await shell.dispose();
  }
});
