import {invokeRawClosure} from "./values.js";
import {retainValues} from "./resources.js";
import {runCallTrampoline} from "./tail-call.js";
import type { Budget } from "./budget.js";
import { guestProxyStates } from "./guest-proxy.js";
import { prepareGuestProxyCall } from "./guest-proxy-call.js";
import { sandboxGetProperty } from "./guest-proxy-get.js";
import { constructGuestProxy } from "./guest-proxy-construct.js";
import { isSandboxPromise, type SandboxCallContext, type SandboxClosure, type SandboxValue } from "./values.js";

export async function invokeBuiltinClosure(
  closure: SandboxClosure,
  args: readonly SandboxValue[],
  budget: Budget,
  context: SandboxCallContext | undefined,
  thisValue: SandboxValue,
  construct = false,
  newTarget?: SandboxClosure
): Promise<SandboxValue> {
  if (context?.invokeClosure !== undefined) {
    return context.invokeClosure(closure, args, thisValue, construct, newTarget);
  }
  const leaveCall = budget.enterCall();
  try {
    return await runCallTrampoline({callee: closure, args, thisValue}, async (target, hop, executionBudget) => {
      const {callee: closure, args, thisValue} = target;
      const constructing = hop === 0 && construct;
      const release = retainValues(budget, () => [closure, thisValue, ...args]);
      try {
        const invocation: SandboxCallContext = {
          ...context,
          stack: context?.stack ?? [],
          thisValue,
          sourceReference: target.sourceReference ?? context?.sourceReference,
          newTarget: constructing ? newTarget ?? closure : undefined,
          getProperty: context?.getProperty ?? ((target, key) => sandboxGetProperty(target, key, target, budget, invocation)),
          invokeClosure: (target, values, receiver, asConstructor, targetConstructor) =>
            invokeBuiltinClosure(target, values, budget, context, receiver, asConstructor, targetConstructor)
        };
        if (guestProxyStates.has(closure))
          return await (constructing
            ? constructGuestProxy(closure, args, budget, invocation, newTarget ?? closure)
            : prepareGuestProxyCall(closure, args, budget, invocation, thisValue));
        const result = await invokeRawClosure(closure, args, invocation, constructing, executionBudget);
        if (isSandboxPromise(result)) await result.synchronousPrefix;
        return result;
      } finally {release();}
    }, budget);
  } finally {
    leaveCall();
  }
}
