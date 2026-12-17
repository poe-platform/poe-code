import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { test } from "node:test";
import { addAbortSignalWaiter, createManagedControlController, toNativeAbortSignal } from "./signals.js";
import { addManagedAbortWaiter, notifyManagedAbortWaiters, subscribeAbort } from "./managed-abort.js";
import { createBytePipe } from "./io.js";

for (const object of [false, true]) {
  for (const multiple of [false, true]) {
    for (const path of ["control", "managed", "external", "subscription"] as const) {
      if (path === "subscription" && object) continue;
      test(`${path} isolates throwing ${object ? "object" : "function"} ${multiple ? "with peers" : "singleton"}`, () => {
        const controller = path === "control" ? createManagedControlController() : new AbortController();
        const { signal } = controller;
        const received: unknown[] = [];
        let calls = 0;
        const faulty = () => { calls++; throw new Error("faulty waiter"); };
        const waiter = object ? { onAbort: faulty } : faulty;
        const add = path === "managed" ? addManagedAbortWaiter : addAbortSignalWaiter;
        if (path === "subscription") {
          subscribeAbort(signal, faulty);
          if (multiple) subscribeAbort(signal, () => { received.push(signal.reason); });
        } else {
          add(signal, waiter);
          if (multiple) add(signal, reason => { received.push(reason); });
        }
        // Invoke the shared native listener directly so a regression is a local
        // assertion failure rather than Node's asynchronous uncaught exception.
        if (path === "external" || path === "subscription") {
          const listener = getEventListeners(signal, "abort")[0]!;
          signal.removeEventListener("abort", listener);
          controller.abort(false);
          assert.doesNotThrow(() => listener());
        } else {
          assert.doesNotThrow(() => controller.abort(false));
          if (path === "managed") assert.doesNotThrow(() => notifyManagedAbortWaiters(signal));
        }
        controller.abort("again");
        if (path === "managed") notifyManagedAbortWaiters(signal);
        assert.equal(calls, 1);
        assert.equal(signal.reason, false);
        assert.deepEqual(received, multiple ? [false] : []);
        if (path !== "control") assert.equal(getEventListeners(signal, "abort").length, 0);
      });
    }
  }
}

test("native bridge failures do not skip managed listeners or onabort", () => {
  const controller = createManagedControlController();
  const native = toNativeAbortSignal(controller.signal);
  addAbortSignalWaiter(native, () => { throw new Error("bridge waiter"); });
  const received: unknown[] = [];
  addAbortSignalWaiter(controller.signal, reason => { received.push(reason); });
  controller.signal.onabort = () => { received.push("onabort"); };
  assert.doesNotThrow(() => controller.abort(null));
  assert.deepEqual(received, [null, "onabort"]);
  assert.equal(native.reason, null);
});

test("a faulty waiter cannot leave a pending pipe read unsettled", async () => {
  const controller = createManagedControlController();
  addAbortSignalWaiter(controller.signal, () => { throw new Error("plugin waiter"); });
  const pipe = createBytePipe({ signal: controller.signal });
  const reading = pipe.endpoints!.read.readable[Symbol.asyncIterator]().next();
  const rejected = assert.rejects(reading, reason => reason === false);
  controller.abort(false);
  await rejected;
  await pipe.abort(false);
});
