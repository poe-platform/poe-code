import {expect, it, vi} from "vitest";
import {Budget} from "./budget.js";
import {createPendingPromiseCapability, pendingPromiseFulfillers} from "./promise.js";
import {createSandboxClosure, isSandboxClosure} from "./values.js";
import {captureGuestHeapNode} from "../snapshot/guest-heap.js";
import {serialize} from "../snapshot/serialize.js";
import {restore} from "../snapshot/restore.js";

it.each(["capability", "driver"])("keeps guest resolvers inert after native %s fulfillment", async route => {
  const capability = createPendingPromiseCapability(new Budget());
  if (route === "driver") pendingPromiseFulfillers.get(capability.promise)!(7);
  else capability.fulfill(7);
  expect(await capability.promise.promise).toBe(7);
  const then = vi.fn();
  await capability.resolve.call([{then: createSandboxClosure({call: then})}]);
  expect(then).not.toHaveBeenCalled();
  expect(captureGuestHeapNode(capability.resolve, value => value)).not.toHaveProperty("action");
  expect(captureGuestHeapNode(capability.reject, value => value)).not.toHaveProperty("action");
});

it("locks guest resolvers while native fulfillment adopts a pending promise", async () => {
  const pending = Promise.withResolvers<number>();
  const capability = createPendingPromiseCapability(new Budget());
  capability.fulfill(pending.promise);
  const then = vi.fn();
  await capability.resolve.call([{then: createSandboxClosure({call: then})}]);
  expect(then).not.toHaveBeenCalled();
  await capability.reject.call(["late rejection"]);
  pending.resolve(9);
  expect(await capability.promise.promise).toBe(9);
});

it("keeps natively fulfilled resolvers inert across repeated checkpoints", async () => {
  const capability = createPendingPromiseCapability(new Budget());
  capability.fulfill(7);
  await capability.promise.promise;
  let resolve = capability.resolve;
  const source = "return 0;";
  for (let cycle = 0; cycle < 2; cycle++) {
    const snapshot = serialize({source, currentAstNodeId: 1,
      scopeChain: [{id: "root", bindings: {resolve}}],
      callStack: [], pendingPromises: [], moduleBindings: {}});
    const state = restore(JSON.parse(JSON.stringify(snapshot)), {source});
    const restored = state.currentScope.lookup("resolve").value;
    if (!isSandboxClosure(restored)) throw new Error("Missing resolver");
    resolve = restored;
    const then = vi.fn();
    await resolve.call([{then: createSandboxClosure({call: then})}]);
    expect(then).not.toHaveBeenCalled();
  }
});
