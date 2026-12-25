import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { InvocationCleanup } from "safe-bash-contracts";
import { createPrCommand } from "./index.js";
import { Budget } from "./internal.js";

test("pre-aborted callers preserve their reason without touching input or output", async () => {
  const caller = new AbortController();
  const reason = new Error("already cancelled");
  caller.abort(reason);
  const fs = createMemoryFuseFileSystem();
  try {
    await assert.rejects(Promise.resolve(createPrCommand({}).execute({
      command: "pr", args: ["-t"], cwd: "/", env: {}, fs,
      signal: caller.signal,
      stdin: { [Symbol.asyncIterator]() { assert.fail("must not acquire input"); } },
      stdout: { async write() { assert.fail("must not write output"); } },
      stderr: { async write() { assert.fail("must not write diagnostics"); } },
    })), error => error === reason);
  } finally { await fs.destroy(); }
});

for (const owned of [false, true]) {
  for (const cancellation of [false, true]) {
    for (const refuses of [false, true]) {
      test(`pending stdout: owned=${owned}, cancellation=${cancellation}, refuses=${refuses}`, async t => {
        const caller = new AbortController();
        const refusal = new Error("sink refused output");
        const input = "alpha\nbeta\n";
        const fs = createMemoryFuseFileSystem();
        const cleanups: InvocationCleanup[] = [];
        let resume!: () => void;
        const release = new Promise<void>(resolve => { resume = resolve; });
        let retained = 0, writes = 0, retired = false;
        let borrowed: Uint8Array | undefined;
        const retain = Budget.prototype.retain;
        t.mock.method(Budget.prototype, "retain", function (this: Budget, amount: number) {
          retain.call(this, amount);
          retained += amount;
        });
        const sink = {
          async write(chunk: Uint8Array) {
            writes++;
            borrowed = chunk;
            await release;
            assert.equal(Buffer.from(chunk).toString(), input);
            if (refuses) throw refusal;
          },
        };
        let outcome: { exitCode: number } | { error: unknown } | undefined;
        const execution = Promise.resolve(createPrCommand({}).execute({
          command: "pr", args: ["-t"], cwd: "/", env: {}, fs,
          signal: caller.signal,
          registerCleanup(cleanup) { cleanups.push(cleanup); },
          stdin: { async *[Symbol.asyncIterator]() {
            try { yield Buffer.from(input); }
            finally { retired = true; }
          } },
          stdout: owned ? {
            async write() { assert.fail("must use the owned sink"); },
            ownedOutput: { ...sink, consumerClosed: new AbortController().signal },
          } : sink,
          stderr: { async write() { assert.fail("must preserve the original failure"); } },
        })).then(result => { outcome = result; }, error => { outcome = { error }; });
        try {
          await setImmediate();
          assert.equal(writes, 1, "the controlled sink must be pending");
          assert.equal(outcome, undefined, "unfinished writes cannot become success");
          const pendingBytes = retained;
          assert.ok(pendingBytes >= input.length * 3);
          if (cancellation) {
            caller.abort(false);
            await setImmediate();
            assert.deepEqual(outcome, { error: false }, "cancellation must settle before the sink");
            assert.equal(retained, pendingBytes, "in-flight bytes must remain accounted for");
            assert.equal(retired, false, "cleanup must wait for the admitted operation");
            assert.equal(Buffer.from(borrowed!).toString(), input);
          }
          resume();
          await execution;
          await Promise.all(cleanups.map(cleanup => cleanup()));
          assert.deepEqual(outcome, cancellation ? { error: false } : refuses ? { error: refusal } : { exitCode: 0 });
          assert.equal(writes, 1);
          assert.equal(retired, true);
          assert.equal(retained, 0);
        } finally {
          resume();
          await execution;
          await Promise.all(cleanups.map(cleanup => cleanup()));
          await fs.destroy();
        }
      });
    }
  }
}
