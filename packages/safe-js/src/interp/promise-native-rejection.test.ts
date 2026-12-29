import {expect, it, vi} from "vitest";
import {Budget} from "./budget.js";
import {createPendingPromiseCapability} from "./promise.js";
import {createSandboxClosure} from "./values.js";
import {captureGuestHeapNode} from "../snapshot/guest-heap.js";

it("keeps resolvers inert and serializable after native rejection", async () => {
  const capability = createPendingPromiseCapability(new Budget());
  const reason = new Error("stopped");
  const rejected = expect(capability.promise.promise).rejects.toBe(reason);
  capability.rejectNative(reason);
  await rejected;
  const then = vi.fn();
  await capability.resolve.call([{then: createSandboxClosure({call: then})}]);
  expect(then).not.toHaveBeenCalled();
  expect(captureGuestHeapNode(capability.resolve, value => value)).toMatchObject({kind: "promise-resolver"});
  expect(captureGuestHeapNode(capability.reject, value => value)).toMatchObject({kind: "promise-resolver"});
});
