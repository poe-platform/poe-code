import assert from "node:assert/strict";
import test from "node:test";
import { createPrintfCommand } from "../../src/commands/printf/index.js";
import { createSshCommands } from "../../src/commands/ssh/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("SSH fatal key status survives shell command substitution", async () => {
  const registry = new CommandRegistry();
  for (const command of [createPrintfCommand(), ...createSshCommands()]) registry.register(command);
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: registry });
  try {
    const result = await shell.exec('for i in 1 2 3; do key=$(ssh-keygen -y -f /missing); status=$?; done; printf "%s:%s" "$status" "$key"');
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "255:");
    assert.ok(result.stderr.includes("ENOENT"));
  } finally { await shell.dispose(); }
});
