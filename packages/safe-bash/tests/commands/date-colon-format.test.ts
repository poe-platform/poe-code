import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createDateCommands } from "../../src/commands/date/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled date preserves misplaced colon widths and supported offsets", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry(createDateCommands()) });
  try {
    const result = await shell.exec("LC_ALL=C TZ=XXX0:01 date -d @0 '+%:8z|%:z|%8:z'");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "%:8z|-00:01|-0000:01\n");
  } finally {
    await shell.dispose();
  }
});
