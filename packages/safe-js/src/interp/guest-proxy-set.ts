import type { PropertyOperationState } from "./property-operation-state.js";
import type { Budget } from "./budget.js";
import type { SandboxCallContext, SandboxClosure, SandboxValue } from "./values.js";
import { guestProxyStates, withGuestProxyTrap } from "./guest-proxy.js";
import { sandboxGetOwnPropertyDescriptor } from "./guest-proxy-descriptor.js";
import { invokeBuiltinClosure } from "./builtin-call.js";
import { defineDataProperty, objectProperties } from "./globals/object-array.js";
import { getSandboxPrototype } from "./object-model.js";
import { accessorClosure, retainedAccessorClosures } from "./accessors.js";
import { retainValues } from "./resources.js";
import { isSandboxModuleNamespace } from "./module-namespace.js";
import { isNumericTypedArray, isTypedArrayIndex } from "./typed-array.js";
import { setTypedArrayMember } from "./globals/numeric-typed-array.js";
import { assertSandboxDataDepth } from "../graph-depth.js";
import { isGuestHostObject, hasHostObjectMember, hostObjectGuestRoot, setHostObjectMember } from "./host-capabilities.js";

export async function sandboxSetProperty(
  target: SandboxValue, key: PropertyKey, value: SandboxValue, receiver: SandboxValue,
  budget: Budget, context?: SandboxCallContext, progress: PropertyOperationState = {phase:"init"}
): Promise<boolean> {
  objectProperties(target, true);
  let descriptor: PropertyDescriptor | undefined;
  const release = retainValues(budget, () => [target, value, receiver, progress, descriptor?.value,
    ...descriptor === undefined ? [] : retainedAccessorClosures(descriptor)]);
  try {
    if (progress.phase === "init" || progress.proxy !== undefined) {
      let depth = progress.lookup?.depth ?? 0;
      for (let current = progress.lookup === undefined ? target : progress.lookup.value!; current !== null;) {
        if (progress.lookup === undefined) budget.visitNode();
        assertSandboxDataDepth(depth);
        progress.lookup = {value: current, depth};
        if (progress.proxy !== undefined || guestProxyStates.has(current as object)) {
          return await withGuestProxyTrap(current as object, "set", budget, context, async ({ target: proxyTarget, handler, trap }) => {
            if (trap === undefined) return sandboxSetProperty(proxyTarget, key, value, receiver, budget, context, progress.child ??= {phase:"init"});
            if (progress.phase === "init") {
              progress.result = Boolean(await invokeBuiltinClosure(trap, [proxyTarget, key as SandboxValue, value, receiver], budget, context, handler));
              progress.phase = "invariant";
            }
            if (!progress.result) return false;
            const targetDescriptor = await sandboxGetOwnPropertyDescriptor(proxyTarget, key, budget, context, progress.child ??= {phase:"init"});
            if (targetDescriptor !== undefined && !targetDescriptor.configurable) {
              if ("value" in targetDescriptor && !targetDescriptor.writable && !Object.is(value, targetDescriptor.value))
                throw new TypeError("Proxy cannot change a frozen target property's value.");
              if (!("value" in targetDescriptor) && targetDescriptor.set === undefined)
                throw new TypeError("Proxy cannot write a protected setterless property.");
            }
            return true;
          }, progress);
        }
        if (isSandboxModuleNamespace(current)) return false;
        if (isNumericTypedArray(current) && typeof key === "string" && isTypedArrayIndex(key)) {
          if (current === receiver) {
            const conversionContext = context?.getProperty === undefined || value === null || typeof value !== "object" ? context : {...context,
              getProperty: async (value: SandboxValue, property: PropertyKey, sourceReference?: SandboxCallContext["sourceReference"]) => {
                const result = await context.getProperty!(value, property, sourceReference, progress.child ??= {phase:"init"});
                delete progress.child;
                return result;
              }
            };
            await setTypedArrayMember(current, key, value, budget, conversionContext,
              progress.conversion ??= {phase:"exotic-get",index:0,hook:undefined});
            return true;
          }
          if (Object.getOwnPropertyDescriptor(current, key) === undefined) return true;
        }
        descriptor = Object.getOwnPropertyDescriptor(objectProperties(current), key);
        if (descriptor !== undefined) break;
        current = getSandboxPrototype(current as object, budget) as SandboxValue;
        progress.lookup = {value: current, depth: ++depth};
        if (current !== null) budget.visitNode();
      }
      if (descriptor !== undefined && !("value" in descriptor)) {
        const setter = accessorClosure(descriptor.set, budget);
        if (setter === undefined) return false;
        progress.result = setter;
        progress.phase = "setter";
      } else {
        if (descriptor !== undefined && !descriptor.writable) return false;
        progress.phase = "receiver";
      }
    }
    if (progress.phase === "setter") {
      await invokeBuiltinClosure(progress.result as SandboxClosure, [value], budget, context, receiver);
      return true;
    }
    if (receiver === null || typeof receiver !== "object") return false;
    if (isGuestHostObject(receiver)) {
      const property = typeof key === "symbol" ? key : String(key);
      const expandos = hostObjectGuestRoot(receiver);
      // Ordinary data assignment must not invoke a native receiver accessor
      // or replace a protected member. Guest expandos retain their own quotas.
      if (hasHostObjectMember(receiver, property) &&
          (expandos === undefined || !Object.hasOwn(expandos, property))) return false;
      setHostObjectMember(receiver, property, value);
      return true;
    }
    if (progress.phase === "receiver") {
      const existing = await sandboxGetOwnPropertyDescriptor(receiver, key, budget, context, progress.child ??= {phase:"init"});
      if (existing !== undefined && (!("value" in existing) || !existing.writable)) return false;
      progress.fields = existing === undefined ? { value, writable: true, enumerable: true, configurable: true } : { value };
      delete progress.child;
      progress.phase = "define";
    }
    return Boolean(await defineDataProperty(receiver, key, progress.fields!, budget, context, false, progress.child ??= {phase:"init"}));
  } finally {
    release();
  }
}
