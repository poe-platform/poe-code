import type {PropertyOperationState} from "./property-operation-state.js";
import type { Budget } from "./budget.js";
import type { SandboxCallContext, SandboxValue } from "./values.js";
import { guestProxyStates, withGuestProxyTrap } from "./guest-proxy.js";
import { sandboxGetOwnPropertyDescriptor } from "./guest-proxy-descriptor.js";
import { invokeBuiltinClosure } from "./builtin-call.js";
import { objectProperties } from "./globals/object-array.js";
import { getSandboxPrototype } from "./object-model.js";
import { accessorClosure, readPropertyDescriptor } from "./accessors.js";
import { retainValues } from "./resources.js";
import { isNumericTypedArray, isTypedArrayIndex } from "./typed-array.js";
import { assertSandboxDataDepth } from "../graph-depth.js";
import { isGuestHostObject, getHostObjectOwnMember, noHostObjectMember } from "./host-capabilities.js";

export function sandboxGetProperty(
  value: SandboxValue, key: PropertyKey, receiver: SandboxValue, budget: Budget, context?: SandboxCallContext,
  invokeGet?: SandboxCallContext["invokeClosure"], progress: PropertyOperationState = {phase:"init"}
): SandboxValue | Promise<SandboxValue> {
  if (typeof key === "number") key = String(key);
  if (progress.phase === "accessor")
    return invokeBuiltinClosure(progress.result as import("./values.js").SandboxClosure, [], budget, context, receiver);
  if (!isGuestHostObject(value) && !guestProxyStates.has(value as object)) objectProperties(value);
  let current = (progress.lookup?.value ?? value) as object, depth = progress.lookup?.depth ?? 0;
  assertSandboxDataDepth(depth);
  for (;;) {
    if (progress.proxy !== undefined || guestProxyStates.has(current)) {
      if (progress.proxy === undefined) budget.visitNode();
      let result: SandboxValue;
      const release = retainValues(budget, () => [receiver, result]);
      return withGuestProxyTrap(current, "get", budget, context, async ({ target, handler, trap }) => {
        if (trap === undefined) return sandboxGetProperty(target, key, receiver, budget, context, invokeGet, progress.child ??= {phase:"init"});
        const args = [target, key as SandboxValue, receiver];
        if (progress.phase === "init") {
          progress.result = await (invokeGet === undefined ? invokeBuiltinClosure(trap, args, budget, context, handler) : invokeGet(trap, args, handler));
          progress.phase = "invariant";
        }
        result = progress.result;
        return finishProxyGet(target, key, result, budget, context, progress.child ??= {phase:"init"});
      }, progress).finally(release);
    }
    if (isGuestHostObject(current)) {
      const own = getHostObjectOwnMember(current, typeof key === "symbol" ? key : String(key));
      if (own !== noHostObjectMember) return own;
      const prototype = getSandboxPrototype(current, budget);
      if (prototype === null) return undefined;
      current = prototype;
      progress.lookup = {value: current as SandboxValue, depth: ++depth};
      budget.visitNode();
      assertSandboxDataDepth(depth);
      continue;
    }
    const descriptor = Object.getOwnPropertyDescriptor(objectProperties(current as SandboxValue), key);
    if (descriptor !== undefined) {
      if (descriptor.get !== undefined && invokeGet === undefined && context?.invokeClosure !== undefined) {
        progress.result = accessorClosure(descriptor.get, budget); progress.phase = "accessor";
        return invokeBuiltinClosure(progress.result!, [], budget, context, receiver);
      }
      return readPropertyDescriptor(descriptor, receiver,
        context === undefined || invokeGet === undefined ? context : {...context, invokeClosure: invokeGet});
    }
    if (isNumericTypedArray(current) && typeof key !== "symbol" && isTypedArrayIndex(String(key))) return undefined;
    const prototype = getSandboxPrototype(current, budget);
    if (prototype === null) return undefined;
    current = prototype;
    progress.lookup = {value: current as SandboxValue, depth: ++depth};
    budget.visitNode();
    assertSandboxDataDepth(depth);
  }
}

export async function finishProxyGet(target: SandboxValue, key: PropertyKey, result: SandboxValue,
  budget: Budget, context?: SandboxCallContext, progress?: PropertyOperationState): Promise<SandboxValue> {
  const release = retainValues(budget, () => [target, result]);
  try {
    const descriptor = await sandboxGetOwnPropertyDescriptor(target, key, budget, context, progress);
    if (descriptor !== undefined && !descriptor.configurable) {
      if ("value" in descriptor && !descriptor.writable && !Object.is(result, descriptor.value))
        throw new TypeError("Proxy cannot change a frozen target property's value.");
      if (!("value" in descriptor) && descriptor.get === undefined && result !== undefined)
        throw new TypeError("Proxy cannot supply a value for a protected getterless property.");
    }
    return result;
  } finally {release();}
}
