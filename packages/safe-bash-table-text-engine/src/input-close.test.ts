import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts";
import { Budget, command, encode, Inputs, settings } from "./table-text/internal.js";

for (const wrapped of [false, true]) {
  for (const failure of [undefined, null, false, 0, new Error("sink rejected"), "success"]) {
    test(`${wrapped ? "command" : "Inputs.close"} preserves flush outcome: ${String(failure)}`, async t => {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/other", encode("b\nc\n"));
      let sourceCloses = 0;
      const attempts: Uint8Array[] = [];
      const written: Uint8Array[] = [];
      const context: CommandContext = {
        command: "paste", args: [], cwd: "/", env: {}, fs,
        stdin: { async *[Symbol.asyncIterator]() {
          try { yield encode("a\n"); yield encode("unused\n"); }
          finally { sourceCloses++; }
        } },
        stdout: { async write(bytes) {
          attempts.push(bytes);
          if (attempts.length === 2 && failure !== "success") throw failure;
          written.push(bytes);
        } },
        stderr: { async write() {} },
        signal: new AbortController().signal,
      };
      const limits = settings({ limits: { maxOutputBytes: 9 } });
      let inputs: Inputs;
      let budget: Budget;
      const closes: ReturnType<typeof t.mock.method>[] = [];
      const run = async (_context: CommandContext, activeBudget: Budget) => {
        budget = activeBudget;
        inputs = new Inputs(context, budget, 10);
        try {
          for (const file of ["-", "/other"]) {
            const reader = await inputs.open(file);
            closes.push(t.mock.method(reader, "close"));
            const row = await reader.next();
            assert.ok(row);
            budget.releaseBytes(row);
          }
          await budget.output([encode("first")]);
          await budget.output([encode("lost")]);
          assert.deepEqual(attempts, [encode("first")]);
          return { exitCode: 0 };
        } finally { await inputs.close(); }
      };
      if (wrapped) {
        const result = await command("paste", limits, run).execute(context);
        assert.equal(result.exitCode, failure === "success" ? 0 : 1);
      } else {
        const activeBudget = new Budget(context, limits);
        try {
          const pending = run(context, activeBudget);
          if (failure === "success") await pending;
          else await assert.rejects(pending, reason => Object.is(reason, failure));
        } finally { activeBudget.dispose(); }
      }
      assert.equal(sourceCloses, 1);
      assert.deepEqual(closes.map(close => close.mock.callCount()), [1, 1]);
      assert.deepEqual(attempts, [encode("first"), encode("lost")]);
      assert.deepEqual(written, failure === "success" ? attempts : [encode("first")]);
      assert.equal(budget!.hasPendingOutput(), false);
      await inputs!.close();
      assert.equal(sourceCloses, 1);
      assert.equal(attempts.length, 2, "closing again must not retransmit rejected output");
    });
  }
}
