import assert from "node:assert/strict";
import { test } from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { createEnableCommand } from "../../src/commands/enable/index.js";

for (const exhaustedInitially of [true, false]) {
  test(`enable: published command preserves execution budget failures, initial=${exhaustedInitially}`, async () => {
    const reason = new Error("execution budget exhausted");
    const disabled = new Set<string>();
    const command = createEnableCommand({ builtins: new Set(["echo", "test"]), disabled });
    const context = {
      args: ["-n", "echo", "test"], signal: new AbortController().signal,
      checkBudget() { if (exhaustedInitially || disabled.has("echo")) throw reason; },
      stdout: { write() { assert.fail("budget failure must not produce output"); } },
      stderr: { write() { assert.fail("budget failure must not produce diagnostics"); } },
    } as unknown as CommandContext;
    await assert.rejects(async () => command.execute(context), error => error === reason);
    assert.deepEqual([...disabled], exhaustedInitially ? [] : ["echo"]);
  });
}
