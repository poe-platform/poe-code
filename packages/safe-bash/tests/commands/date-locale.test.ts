import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createDateCommands } from "../../src/commands/date/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled date honors locales through execution and command substitution", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry(createDateCommands()) });
  try {
    const direct = await shell.exec("LC_TIME=fr_FR.UTF-8 date -u -d 2024-01-05 '+%A %x'");
    assert.equal(direct.exitCode, 0);
    assert.equal(direct.stderr, "");
    assert.equal(direct.stdout, "vendredi 05/01/2024\n");
    const substitution = await shell.exec("stamp=$(LC_ALL=ja_JP.UTF-8 date -u -d 2024-01-05 '+%EY %Od')", { onState() {} });
    assert.equal(substitution.exitCode, 0);
    assert.equal(substitution.stderr, "");
    assert.equal(substitution.stdout, "");
    assert.ok(substitution?.state?.variables);
    assert.equal(substitution.state?.variables.stamp, "令和06年 五");
    const unchanged = await shell.exec("date -u -d 2024-01-05 '+%A %x'");
    assert.equal(unchanged.exitCode, 0);
    assert.equal(unchanged.stderr, "");
    assert.equal(unchanged.stdout, "Friday 01/05/24\n");
  } finally {
    await shell.dispose();
  }
});
