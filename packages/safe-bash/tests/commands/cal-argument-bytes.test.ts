import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCalCommands } from "../../src/commands/cal/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled cal enforces UTF-8 byte limits before help in shell execution", async () => {
  const shell = new Shell({
    fs: createMemoryFuseFileSystem(),
    commands: new CommandRegistry(createCalCommands({ limits: { maxArgumentBytes: 8 } })),
  });
  try {
    const exact = await shell.exec("cal --help é");
    assert.equal(exact.exitCode, 0);
    assert.equal(exact.stderr, "");
    assert.ok(exact.stdout.startsWith("Usage:\n"));

    const over = await shell.exec("cal --help 😀");
    assert.equal(over.exitCode, 1);
    assert.equal(over.stdout, "");
    assert.equal(over.stderr, "cal: argument list too long\n");
  } finally {
    await shell.dispose();
  }
});
