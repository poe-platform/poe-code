import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createCsplitCommand } from "./index.js";
import { Budget, settings } from "./internal.js";
import { Lifecycle, Lines } from "./io.js";

function context(signal: AbortSignal, args: string[] = []): CommandContext {
  return {
    command: "csplit", args, cwd: "/", env: {}, signal,
    fs: createMemoryFuseFileSystem(), stdin: toByteSource("a\nb\n"),
    stdout: { async write() {} }, stderr: { async write() {} },
  };
}

for (const [args, exitCode] of [
  [["--help"], 0], [["--version"], 0], [["--bad-option"], 1],
  [["-", "2"], 0], [["-", "4"], 1],
] as const) {
  test(`completed ${args.join(" ")} invocations release shared signal listeners`, async () => {
    const { signal } = new AbortController();
    signal.addEventListener("abort", () => {});
    const baseline = getEventListeners(signal, "abort");
    const command = createCsplitCommand();
    for (let invocation = 0; invocation < 8; invocation++) {
      const cleanups: (() => void | Promise<void>)[] = [];
      const result = await command.execute({
        ...context(signal, [...args]), registerCleanup: cleanup => { cleanups.push(cleanup); },
      });
      assert.equal(result.exitCode, exitCode);
      assert.deepEqual(getEventListeners(signal, "abort"), baseline);
      for (const cleanup of cleanups) { await cleanup(); await cleanup(); }
      assert.deepEqual(getEventListeners(signal, "abort"), baseline);
    }
  });
}

test("pre-aborted invocations leave the signal listeners unchanged", async () => {
  const controller = new AbortController();
  const reason = new Error("cancelled before invocation");
  controller.abort(reason);
  const baseline = getEventListeners(controller.signal, "abort");
  const command = createCsplitCommand();
  for (let invocation = 0; invocation < 8; invocation++) {
    await assert.rejects(async () => command.execute(context(controller.signal, ["--help"])), error => error === reason);
    assert.deepEqual(getEventListeners(controller.signal, "abort"), baseline);
  }
});

for (const ownAborted of [false, true]) {
  test(`budget observes live cancellation with ${ownAborted ? "own" : "native"} aborted property`, () => {
    const controller = new AbortController();
    let aborted = false;
    if (ownAborted) Object.defineProperty(controller.signal, "aborted", { get: () => aborted });
    const budget = new Budget(context(controller.signal), settings({ limits: { maxWork: 2 } }));
    budget.charge();
    const reason = new Error("cancelled during invocation");
    controller.abort(reason);
    aborted = true;
    assert.throws(() => budget.charge(), error => error === reason);
    assert.equal(budget.remaining(), 1);
  });
}

for (const fails of [false, true]) {
  test(`lifecycle close is idempotent after ${fails ? "failed" : "successful"} cleanup`, async () => {
    const { signal } = new AbortController();
    const baseline = getEventListeners(signal, "abort");
    const lifecycle = new Lifecycle(new Budget(context(signal), settings({})));
    let calls = 0;
    const reason = new Error("cleanup failed");
    lifecycle.cleanup(async () => { calls++; if (fails) throw reason; });
    const closing = lifecycle.close();
    assert.equal(lifecycle.close(), closing);
    if (fails) await assert.rejects(closing, error => error === reason);
    else await closing;
    assert.equal(lifecycle.close(), closing);
    assert.equal(calls, 1);
    assert.deepEqual(getEventListeners(signal, "abort"), baseline);
  });
}

test("aborted pending stdin settles before close returns its iterator", async () => {
  const controller = new AbortController();
  const baseline = getEventListeners(controller.signal, "abort");
  let start!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  let settle!: (result: IteratorResult<Uint8Array>) => void;
  const pending = new Promise<IteratorResult<Uint8Array>>(resolve => { settle = resolve; });
  let returns = 0;
  const lifecycle = new Lifecycle(new Budget({
    ...context(controller.signal),
    stdin: {
      [Symbol.asyncIterator]() {
        return {
          next() { start(); return pending; },
          async return() { returns++; return { done: true, value: undefined }; },
        };
      },
    },
  }, settings({})));
  const reading = new Lines(lifecycle).get(1);
  await started;
  const reason = new Error("cancelled during stdin read");
  controller.abort(reason);
  const rejection = assert.rejects(Promise.resolve(reading), error => error === reason);
  const closing = lifecycle.close();
  assert.equal(returns, 0);
  settle({ done: false, value: Uint8Array.of(97, 10) });
  await rejection;
  await closing;
  assert.equal(returns, 1);
  assert.equal(lifecycle.close(), closing);
  assert.deepEqual(getEventListeners(controller.signal, "abort"), baseline);
});
