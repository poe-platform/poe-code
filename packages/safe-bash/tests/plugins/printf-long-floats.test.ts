import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { printfCommand } from "../../src/commands/printf/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";

test("published printf accepts long floating operands in shell assignments", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry([printfCommand]) });
  try {
    const result = await shell.exec(`printf -v value '%.1f' ${"0".repeat(20000)}1; printf '%s|%g' "$value" 1`);
    assert.equal(result.stdout, "1.0|1");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  } finally { await shell.dispose(); }
});
