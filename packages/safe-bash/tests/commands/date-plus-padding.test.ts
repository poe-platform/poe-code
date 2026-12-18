import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createDateCommands } from "../../src/commands/date/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled date supports GNU plus-padding through the selected calendar engine", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry(createDateCommands()) });
  try {
    const result = await shell.exec("date -u -d @0 '+%+5Y|%+3C|%+12F|%5Y|%C|%F|%+'");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "+1970|+19|+01970-01-01|01970|19|1970-01-01|%+\n");
  } finally {
    await shell.dispose();
  }
});
