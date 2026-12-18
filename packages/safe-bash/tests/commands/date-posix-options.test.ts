import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createDateCommands } from "../../src/commands/date/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled date respects POSIX option order through shell assignments and substitutions", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry(createDateCommands()) });
  try {
    for (const script of [
      "POSIXLY_CORRECT=1 date +%s -d @0",
      "POSIXLY_CORRECT= date +%s -d @0",
      "export POSIXLY_CORRECT=1; value=$(date +%s -d @0)",
    ]) {
      const result = await shell.exec(script);
      assert.equal(result.exitCode, 1, script);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes("date: expected +FORMAT;"), result.stderr);
    }
    const leading = await shell.exec("date -d @0 -- +%s");
    assert.equal(leading.exitCode, 0);
    assert.equal(leading.stdout, "0\n");
    assert.equal(leading.stderr, "");
    const unset = await shell.exec('unset POSIXLY_CORRECT; value=$(date +%s -d @0); date -d "@$value" +%s');
    assert.equal(unset.exitCode, 0);
    assert.equal(unset.stdout, "0\n");
    assert.equal(unset.stderr, "");
  } finally {
    await shell.dispose();
  }
});
