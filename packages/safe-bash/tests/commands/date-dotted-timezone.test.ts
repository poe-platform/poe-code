import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createDateCommands } from "../../src/commands/date/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled date accepts dotted timezone abbreviations and corrections", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry(createDateCommands()) });
  try {
    const result = await shell.exec("date -u -d '2024-01-05 00:00 U.T.C.' +%FT%T; date -u -d '2024-01-05 00:00 E.S.T.' +%FT%T; date -u -d '2024-01-05 00:00 U.T.C.+2' +%FT%T");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "2024-01-05T00:00:00\n2024-01-05T05:00:00\n2024-01-04T22:00:00\n");
  } finally {
    await shell.dispose();
  }
});
