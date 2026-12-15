import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { filesystemOutputBudgets } from "../../src/contracts/filesystem-output-budget.js";
import { Shell } from "../../src/shell/index.js";

for (const maxOutputBytes of [8, Infinity]) {
  for (const command of ["allowance", "VALUE=1 allowance", "for value in one two; do allowance; done"]) {
    test(`command output admission reports ${maxOutputBytes} for ${command}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const shell = new Shell({ fs, limits: { maxOutputBytes } });
      let calls = 0;
      shell.register({ name: "allowance", async execute(context) {
        assert.ok(context.registerCleanup);
        const budget = filesystemOutputBudgets.get(context.registerCleanup);
        assert.equal(budget?.remainingBytes?.(), maxOutputBytes - calls);
        await context.stdout.write(new Uint8Array([120]));
        calls++;
        assert.equal(budget?.remainingBytes?.(), maxOutputBytes - calls);
        return { exitCode: 0 };
      } });
      try {
        const result = await shell.exec(command);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(calls, command.startsWith("for") ? 2 : 1);
        assert.equal(result.stdout, "x".repeat(calls));
      } finally { await shell.dispose(); await fs.destroy(); }
    });
  }
}
