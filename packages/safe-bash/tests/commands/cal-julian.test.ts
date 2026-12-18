import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCalCommands } from "../../src/commands/cal/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled cal preserves reform ordinals in execution and substitution", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry(createCalCommands()) });
  try {
    const direct = await shell.exec("cal -j 9 1752");
    assert.equal(direct.exitCode, 0);
    assert.equal(direct.stderr, "");
    assert.equal(direct.stdout.split("\n")[2]?.trimEnd(), "        245 246 258 259 260");
    assert.equal(direct.stdout.split("\n")[4]?.trimEnd(), "268 269 270 271 272 273 274");
    const substitution = await shell.exec('calendar=$(cal -j 9 1752)', { onState() {} });
    assert.equal(substitution.exitCode, 0);
    assert.equal(substitution.stderr, "");
    assert.equal(substitution.stdout, "");
    assert.ok(substitution?.state?.variables);
    assert.equal(substitution.state?.variables.calendar, direct.stdout.slice(0, -1));
    const vertical = await shell.exec("ncal -j 9 1752");
    assert.equal(vertical.exitCode, 0);
    assert.equal(vertical.stderr, "");
    assert.equal(vertical.stdout.split("\n")[5]?.trimEnd(), "Th 258 265 272");
  } finally {
    await shell.dispose();
  }
});
