import {expect, it, vi} from "vitest";
import {activeCancellation, withCancellationSignal} from "./cancel.js";
import {createSandboxClosure} from "./values.js";

it("bounds cancellation context allocation across repeated guest calls", () => {
  const signal = new AbortController().signal;
  const observed = new Set<unknown>();
  const leaf = createSandboxClosure({sandbox: true, call: () => {
    observed.add(activeCancellation.getStore());
    return 7;
  }});
  const parent = createSandboxClosure({sandbox: true, call: () => leaf.call([])});
  const contexts = vi.spyOn(activeCancellation, "run");
  try {
    withCancellationSignal(signal, () => {
      for (let index = 0; index < 64; index++) expect(parent.call([])).toBe(7);
    });
    expect(contexts).toHaveBeenCalledTimes(1);
    expect([...observed]).toEqual([{signal, host: false}]);
    expect(activeCancellation.getStore()).toBeUndefined();
  } finally {contexts.mockRestore();}
});

it("switches ownership for reentrant guest callbacks and restores their host caller", async () => {
  const signal = new AbortController().signal;
  const observed: unknown[] = [];
  const guest = createSandboxClosure({sandbox: true, call: async () => {
    observed.push(activeCancellation.getStore());
    await Promise.resolve();
    observed.push(activeCancellation.getStore());
    return 7;
  }});
  const host = createSandboxClosure({call: async () => {
    observed.push(activeCancellation.getStore());
    const result = await guest.call([]);
    observed.push(activeCancellation.getStore());
    return result;
  }});
  expect(await withCancellationSignal(signal, () => host.call([]))).toBe(7);
  expect(observed).toEqual([
    {signal, host: true}, {signal, host: false},
    {signal, host: false}, {signal, host: true}
  ]);
  expect(observed[1]).toBe(observed[2]);
  expect(observed[0]).toBe(observed[3]);
  expect(activeCancellation.getStore()).toBeUndefined();
});

it("keeps concurrent guest continuations on their own cancellation signals", async () => {
  const first = new AbortController(), second = new AbortController();
  const ready = Promise.withResolvers<void>();
  const guest = createSandboxClosure({sandbox: true, call: async () => {
    const before = activeCancellation.getStore();
    await ready.promise;
    expect(activeCancellation.getStore()).toBe(before);
    return before?.signal?.aborted;
  }});
  const a = withCancellationSignal(first.signal, () => guest.call([]));
  const b = withCancellationSignal(second.signal, () => guest.call([]));
  first.abort(new Error("first only"));
  ready.resolve();
  expect(await Promise.all([a, b])).toEqual([true, false]);
  expect(activeCancellation.getStore()).toBeUndefined();
});
