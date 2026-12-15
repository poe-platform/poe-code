import assert from "node:assert/strict";
import { test } from "node:test";
import type { CommandContext, InvocationCleanup } from "safe-bash-contracts/command";
import { createBoundedRegexProvider } from "./execution/bounded-provider.js";
import { RegexExecutor, withRegexSession, type RegexSession } from "./execution/portable.js";

for (const asynchronous of [false, true]) {
  for (const registration of ["void", "array.push", "function"] as const) {
    test(`public ${registration} registration ignores its return with ${asynchronous ? "asynchronous" : "synchronous"} cleanup`, async t => {
      const provider = createBoundedRegexProvider();
      // An external provider requires asynchronous worker retirement.
      const executor = new RegexExecutor(asynchronous ? { createWorker: options => provider.createWorker(options) } : provider);
      t.after(() => executor.dispose());
      const callbacks: InvocationCleanup[] = [];
      const registerCleanup: CommandContext["registerCleanup"] = registration === "void"
        ? cleanup => { callbacks.push(cleanup); }
        : registration === "array.push"
          ? cleanup => callbacks.push(cleanup)
          : cleanup => {
            callbacks.push(cleanup);
            return () => { assert.fail("public registration return must be ignored"); };
          };
      const context = { signal: new AbortController().signal, registerCleanup } as CommandContext;
      let usedSession: RegexSession | undefined;
      const result = await withRegexSession(context, executor, async session => {
        usedSession = session;
        if (asynchronous) {
          assert.deepEqual(await session.run(
            { kind: "grep", patterns: ["hit"], fixed: false, extended: false, insensitive: false, whole: false, word: false },
            [{ bytes: new TextEncoder().encode("hit"), all: false, terminated: true }],
          ), [[{ start: 0, end: 3 }]]);
        }
        assert.equal(session.canCloseSync(), !asynchronous);
        return { exitCode: 0 };
      });
      assert.deepEqual(result, { exitCode: 0 });
      assert.ok(usedSession?.closed);
      assert.equal(callbacks.length, 1);
      await callbacks[0]!();
      const next = executor.open(context.signal);
      await callbacks[0]!();
      assert.equal(next.closed, undefined, "retained cleanup must not close a later session");
      await next.close();
    });
  }
}

test("internal scope registration deregisters synchronous session cleanup", async t => {
  const executor = new RegexExecutor(createBoundedRegexProvider());
  t.after(() => executor.dispose());
  const callbacks = new Set<InvocationCleanup>();
  let unregistered = 0;
  const context = {
    signal: new AbortController().signal,
    registerCleanup() { assert.fail("internal scope must take precedence"); },
    registerScopeCleanup(cleanup: InvocationCleanup) {
      callbacks.add(cleanup);
      return () => { assert.equal(callbacks.delete(cleanup), true); unregistered++; };
    },
  } as unknown as CommandContext;
  assert.deepEqual(await withRegexSession(context, executor, () => ({ exitCode: 0 })), { exitCode: 0 });
  assert.equal(unregistered, 1);
  assert.equal(callbacks.size, 0);
});

for (const outcome of ["failure", "cancellation"] as const) {
  test(`public array.push registration preserves ${outcome} and closes the session`, async t => {
    const executor = new RegexExecutor(createBoundedRegexProvider());
    t.after(() => executor.dispose());
    const controller = new AbortController();
    const callbacks: InvocationCleanup[] = [];
    const registerCleanup: CommandContext["registerCleanup"] = cleanup => callbacks.push(cleanup);
    const context = { signal: controller.signal, registerCleanup } as CommandContext;
    const failure = new Error(outcome);
    let usedSession: RegexSession | undefined;
    await assert.rejects(withRegexSession(context, executor, session => {
      usedSession = session;
      if (outcome === "cancellation") controller.abort(failure);
      else throw failure;
      return { exitCode: 0 };
    }), error => error === failure);
    assert.ok(usedSession?.closed);
    await callbacks[0]!();
  });
}
