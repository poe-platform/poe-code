import type { Budget } from "./budget.js";
import type { SandboxCallContext, SandboxValue } from "./values.js";
import { guestProxyStates, withGuestProxyTrap } from "./guest-proxy.js";
import { sandboxGetOwnPropertyDescriptor } from "./guest-proxy-descriptor.js";
import { invokeBuiltinClosure } from "./builtin-call.js";
import { objectProperties } from "./globals/object-array.js";
import { getSandboxPrototype } from "./object-model.js";
import { readPropertyDescriptor } from "./accessors.js";
import { retainValues } from "./resources.js";
import { isNumericTypedArray, isTypedArrayIndex } from "./typed-array.js";
import { assertSandboxDataDepth } from "../graph-depth.js";
import { isGuestHostObject, getHostObjectOwnMember, noHostObjectMember } from "./host-capabilities.js";

export function sandboxGetProperty(
  value: SandboxValue, key: PropertyKey, receiver: SandboxValue, budget: Budget, context?: SandboxCallContext,
  invokeGet?: SandboxCallContext["invokeClosure"]
): SandboxValue | Promise<SandboxValue> {
  if (typeof key === "number") key = String(key);
  if (!isGuestHostObject(value)) objectProperties(value);
  let current = value as object, depth = 0;
  for (;;) {
    if (guestProxyStates.has(current)) {
      budget.visitNode();
      let result: SandboxValue;
      const release = retainValues(budget, () => [receiver, result]);
      return withGuestProxyTrap(current, "get", budget, context, async ({ target, handler, trap }) => {
        if (trap === undefined) return sandboxGetProperty(target, key, receiver, budget, context, invokeGet);
        const args = [target, key as SandboxValue, receiver];
        result = await (invokeGet === undefined ? invokeBuiltinClosure(trap, args, budget, context, handler) : invokeGet(trap, args, handler));
        return finishProxyGet(target, key, result, budget, context);
      }).finally(release);
    }
    if (isGuestHostObject(current)) {
      const own = getHostObjectOwnMember(current, typeof key === "symbol" ? key : String(key));
      if (own !== noHostObjectMember) return own;
      const prototype = getSandboxPrototype(current, budget);
      if (prototype === null) return undefined;
      budget.visitNode();
      assertSandboxDataDepth(++depth);
      current = prototype;
      continue;
    }
    const descriptor = Object.getOwnPropertyDescriptor(objectProperties(current as SandboxValue), key);
    if (descriptor !== undefined) return readPropertyDescriptor(descriptor, receiver,
      context === undefined || invokeGet === undefined ? context : {...context, invokeClosure: invokeGet});
    if (isNumericTypedArray(current) && typeof key !== "symbol" && isTypedArrayIndex(String(key))) return undefined;
    const prototype = getSandboxPrototype(current, budget);
    if (prototype === null) return undefined;
    budget.visitNode();
    assertSandboxDataDepth(++depth);
    current = prototype;
  }
}

export async function finishProxyGet(target: SandboxValue, key: PropertyKey, result: SandboxValue,
  budget: Budget, context?: SandboxCallContext): Promise<SandboxValue> {
  const release = retainValues(budget, () => [target, result]);
  try {
    const descriptor = await sandboxGetOwnPropertyDescriptor(target, key, budget, context);
    if (descriptor !== undefined && !descriptor.configurable) {
      if ("value" in descriptor && !descriptor.writable && !Object.is(result, descriptor.value))
        throw new TypeError("Proxy cannot change a frozen target property's value.");
      if (!("value" in descriptor) && descriptor.get === undefined && result !== undefined)
        throw new TypeError("Proxy cannot supply a value for a protected getterless property.");
    }
    return result;
  } finally {release();}
}
