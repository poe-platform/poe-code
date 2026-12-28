import type {PropertyOperationState} from "./property-operation-state.js";
import type { Budget } from "./budget.js";
import { isSandboxClosure, type SandboxCallContext, type SandboxValue } from "./values.js";
import { requireActiveGuestProxy, withGuestProxyTrap } from "./guest-proxy.js";
import {TailCallHandoff} from "./tail-call.js";
import { retainValues } from "./resources.js";

export async function prepareGuestProxyCall(
  proxy: object, args: readonly SandboxValue[], budget: Budget,
  context: SandboxCallContext | undefined, thisValue: SandboxValue, progress: PropertyOperationState = {phase: "init"}
): Promise<TailCallHandoff> {
  if (!isSandboxClosure(proxy)) throw new TypeError("Proxy target is not callable.");
  if (progress.proxy === undefined) {
    requireActiveGuestProxy(proxy);
    budget.visitNode();
  }
  let argumentsList: SandboxValue[] | undefined;
  const release = retainValues(budget, () => [proxy, thisValue, ...args, argumentsList]);
  try {
    return await withGuestProxyTrap(proxy, "apply", budget, context, async ({ target, handler, trap }) => {
      if (!isSandboxClosure(target)) throw new TypeError("Proxy target is not callable.");
      if (trap === undefined) return new TailCallHandoff(target, thisValue, args);
      budget.allocateArrayLength(args.length);
      argumentsList = [...args];
      return new TailCallHandoff(trap, handler, [target, thisValue, argumentsList]);
    }, progress);
  } finally {
    release();
  }
}
