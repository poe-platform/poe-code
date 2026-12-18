import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createDateCommands } from "../../src/commands/date/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled date preserves negative-zero centuries through the selected calendar engine", async () => {
  const date = new Date(0);
  date.setUTCFullYear(-1, 0, 1);
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry(createDateCommands()) });
  try {
    const result = await shell.exec(`date -u -d @${date.getTime() / 1000} '+%Y|%C|%+3C'`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "-001|-0|-00\n");
  } finally {
    await shell.dispose();
  }
});
