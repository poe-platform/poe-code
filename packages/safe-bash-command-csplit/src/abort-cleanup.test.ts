import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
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

for (const mode of ["empty", "buffered", "cleanup failure"]) test(`aborted ${mode} stdin closes without waiting for its producer`, async () => {
  const controller = new AbortController();
  const baseline = getEventListeners(controller.signal, "abort");
  let start!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  let settle!: (result: IteratorResult<Uint8Array>) => void;
  const pending = new Promise<IteratorResult<Uint8Array>>(resolve => { settle = resolve; });
  let reads = 0, returns = 0, cleaned = 0;
  const cleanupError = new Error("iterator cleanup failed");
  const lifecycle = new Lifecycle(new Budget({
    ...context(controller.signal),
    stdin: {
      [Symbol.asyncIterator]() {
        return {
          next() {
            if (++reads === 1 && mode !== "empty") return Promise.resolve({ done: false as const, value: new TextEncoder().encode("a\npartial") });
            start(); return pending;
          },
          async return() {
            returns++;
            if (mode === "cleanup failure") throw cleanupError;
            return { done: true as const, value: undefined };
          },
        };
      },
    },
  }, settings({})));
  const input = new Lines(lifecycle);
  lifecycle.cleanup(async () => { cleaned++; });
  const reading = input.get(mode === "empty" ? 1 : 2);
  await started;
  const buffers = Reflect.get(lifecycle.budget, "buffers") as Map<object, number>;
  if (mode !== "empty") assert.ok(buffers.size > 0);
  const reason = new Error("cancelled during stdin read");
  controller.abort(reason);
  let closed = false;
  const rejection = assert.rejects(Promise.resolve(reading), error => error === reason);
  const closing = lifecycle.close();
  const cleanup = mode === "cleanup failure" ? assert.rejects(closing, error => error === cleanupError) : closing;
  const completion = Promise.all([rejection, cleanup]).then(() => { closed = true; });
  try {
    await setImmediate();
    assert.equal(closed, true, "cancellation must settle before the producer");
    assert.equal(returns, 1);
    assert.equal(cleaned, 1, "other cleanup still runs after iterator return fails");
    assert.equal(buffers.size, 0);
    assert.equal((Reflect.get(input, "partial") as Uint8Array[]).length, 0);
  } finally {
    settle({ done: false, value: Uint8Array.of(97, 10) });
    await completion;
  }
  assert.equal((Reflect.get(input, "lines") as Map<number, Uint8Array>).size, 0);
  assert.equal(returns, 1);
  assert.equal(lifecycle.close(), closing);
  assert.deepEqual(getEventListeners(controller.signal, "abort"), baseline);
});
