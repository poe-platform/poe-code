import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createDateCommands } from "../../src/commands/date/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled date accepts dotted months and rejects malformed tokens", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry(createDateCommands()) });
  try {
    const result = await shell.exec("date -u -d 'Sep. 5 2024' +%F; date -u -d '5 Sep. 2024 tomorrow' +%F");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "2024-09-05\n2024-09-06\n");

    const invalid = await shell.exec("date -u -d 'Sep.. 5 2024' +%F");
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.match(invalid.stderr, /unsupported or invalid date/);
  } finally {
    await shell.dispose();
  }
});
