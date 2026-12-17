import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createStandardCommands } from "../../src/commands/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { createTimeoutCommands, evalSyncTimeout } from "../../src/commands/timeout/index.js";

test("timeout preserves child output through the public helper and shell substitution", async () => {
  const shell = new Shell({
    fs: createMemoryFuseFileSystem(),
    commands: new CommandRegistry([...createStandardCommands(), ...createTimeoutCommands()]),
  });
  try {
    for (const args of [
      ["printf", "%d", "9007199254740993"],
      ["printf", "%d", "42"],
      ["true", "--help"],
      ["true", "--version"],
      ["true"],
    ]) {
      const source = `timeout 5 ${args.join(" ")}`;
      const direct = await shell.exec(source);
      assert.equal(direct.exitCode, 0, source);
      assert.equal(direct.stderr, "", source);
      if (args[0] === "printf") assert.equal(direct.stdout, args[2], source);
      assert.equal(evalSyncTimeout(["5", ...args]), direct.stdout, source);
      const substitution = await shell.exec(`value="$(${source})"; status=$?; printf '%s' "$value"; exit "$status"`);
      assert.equal(substitution.exitCode, 0, source);
      assert.equal(substitution.stderr, "", source);
      assert.equal(substitution.stdout, direct.stdout.trimEnd(), source);
    }
  } finally {
    await shell.dispose();
  }
});
