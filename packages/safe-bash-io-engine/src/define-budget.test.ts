import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { define, RESOLVED_EXIT_ZERO } from "./internal.js";

for (const reason of [new Error("budget"), new FsError("EFBIG"), undefined]) {
  for (const mode of ["entry", "sync", "async", "caught"] as const) {
    test(`define preserves ${String(reason)} budget failure at ${mode}`, async () => {
      let calls = 0;
      let writes = 0;
      const context: CommandContext = {
        command: "probe", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write() { writes++; } }, stderr: { async write() { writes++; } },
        checkBudget() { if (++calls === (mode === "entry" ? 1 : 2)) throw reason; },
      };
      const command = define("probe", mode === "async" ? async context => {
        await Promise.resolve();
        context.checkBudget?.();
        return { exitCode: 0 };
      } : context => {
        if (mode === "caught") { try { context.checkBudget?.(); } catch { /* command-local error handler */ } }
        else context.checkBudget?.();
        return RESOLVED_EXIT_ZERO;
      });
      await assert.rejects(async () => command.execute(context), error => Object.is(error, reason));
      assert.equal(writes, 0);
    });
  }
}
