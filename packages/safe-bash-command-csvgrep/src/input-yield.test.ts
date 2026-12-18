import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext, InvocationCleanup } from "safe-bash-contracts/command";
import { csvgrep } from "./index.js";
import { nativeSource } from "./test-filesystem.js";

const encoder = new TextEncoder();
const count = 12000;

for (const phase of ["empty CSV", "match file", "large match chunk", "ordinary CSV", "shared empty stdin"] as const) {
  for (const work of [Infinity, 1_000_000]) {
    test(`${phase} yields for cancellation with frozen time and work=${work}`, async t => {
      t.mock.method(Date, "now", () => 0);
      t.mock.method(performance, "now", () => 0);
      const controller = new AbortController();
      const reason = new Error("cancel input");
      const cleanups: InvocationCleanup[] = [];
      const chunks = phase === "large match chunk" ? 2 : count;
      let pulls = 0, returns = 0, writes = 0, writesAtTurn = -1, pullsAtTurn = -1;
      const chunk = phase === "empty CSV" || phase === "shared empty stdin"
        ? new Uint8Array() : encoder.encode(phase === "large match chunk" ? "a\n".repeat(count) : "a\n");
      const producer = {
        async next(): Promise<IteratorResult<Uint8Array>> {
          if (pulls === chunks) return { done: true, value: undefined };
          pulls++;
          return { done: false, value: chunk };
        },
        async return(): Promise<IteratorResult<Uint8Array>> {
          returns++;
          return { done: true, value: undefined };
        }
      };
      const source = { [Symbol.asyncIterator]: () => producer };
      const matchFile = phase === "match file" || phase === "large match chunk";
      const fs = await nativeSource(matchFile ? ["/vfs/F"] : [], () => source);
      const context: CommandContext = {
        command: "csvgrep",
        args: ["-cx", matchFile ? "-fF" : phase === "shared empty stdin" ? "-f-" : "-ma"],
        cwd: "/vfs", env: {}, fs, signal: controller.signal,
        stdin: matchFile ? (async function* () { yield encoder.encode("x\na\n"); })()
          : phase === "ordinary CSV" ? (async function* () { yield encoder.encode("x\n"); yield* source; })()
          : source,
        stdout: { async write() { writes++; assert.equal(controller.signal.aborted, false); } },
        stderr: { async write() { writes++; assert.equal(controller.signal.aborted, false); } },
        registerCleanup(cleanup) { cleanups.push(cleanup); }
      };
      const turn = setImmediate(() => {
        pullsAtTurn = pulls;
        writesAtTurn = writes;
        controller.abort(reason);
      });
      try {
        await assert.rejects(csvgrep(context, undefined, { limits: { work } }), error => error === reason);
        assert.ok(pullsAtTurn > 0 && pullsAtTurn < chunks, `input pulls before cancellation: ${pullsAtTurn}`);
        if (phase === "empty CSV" || phase === "shared empty stdin") assert.ok(pullsAtTurn <= 4096);
        assert.equal(pulls, pullsAtTurn);
        assert.equal(returns, 1);
        assert.equal(writes, writesAtTurn);
        if (phase !== "ordinary CSV") assert.equal(writes, 0);
        for (const cleanup of cleanups) { await cleanup(); await cleanup(); }
        assert.equal(returns, 1);
        assert.equal(writes, writesAtTurn);
      } finally { clearImmediate(turn); }
    });
  }
}

test("empty input pulls still exhaust a finite work budget", async () => {
  let pulls = 0, returns = 0;
  const context: CommandContext = {
    command: "csvgrep", args: ["-cx", "-ma"], cwd: "/vfs", env: {},
    fs: await nativeSource([], () => { throw new Error("unexpected file read"); }),
    signal: new AbortController().signal,
    stdin: { [Symbol.asyncIterator]: () => ({
      async next() { pulls++; return { done: false as const, value: new Uint8Array() }; },
      async return() { returns++; return { done: true as const, value: undefined }; }
    }) },
    stdout: { async write() { assert.fail("unexpected output"); } },
    stderr: { async write() {} }
  };
  const result = await csvgrep(context, undefined, { limits: { work: 64 } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.accounting.work, 64);
  assert.ok(pulls > 0 && pulls < 64);
  assert.equal(returns, 1);
});
