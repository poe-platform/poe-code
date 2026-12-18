import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createDateCommands } from "../../src/commands/date/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled date accepts --uct in shell execution and command substitution", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry(createDateCommands()) });
  try {
    for (const script of [
      "TZ=XXX-2 date --uct -d @0 +%z",
      'export TZ=XXX-2; value=$(date --uct -d @0 +%z); date --uct -d @0 "+$value"',
    ]) {
      const result = await shell.exec(script);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "+0000\n");
      assert.equal(result.stderr, "");
    }
    const invalid = await shell.exec("date --uct=value -d @0 +%z");
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.equal(invalid.stderr, "date: option does not allow an argument: --uct\n");
  } finally {
    await shell.dispose();
  }
});
