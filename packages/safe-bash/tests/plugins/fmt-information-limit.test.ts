import assert from "node:assert/strict";
import test from "node:test";
import { CommandRegistry } from "safe-bash-contracts/command";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { Shell } from "../../src/shell/shell.js";
import { createFmtCommand } from "../../src/commands/fmt/index.js";

test("bundled fmt enforces information output limits through the shell", async () => {
  const shell = new Shell({
    fs: createMemoryFuseFileSystem(),
    commands: new CommandRegistry([createFmtCommand({ limits: { outputBytes: 0 } })]),
  });
  try {
    for (const option of ["--help", "--version"]) {
      const result = await shell.exec(`fmt ${option} /missing`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "", "fmt: output limit exceeded\n"]);
    }
  } finally { await shell.dispose(); }
});
