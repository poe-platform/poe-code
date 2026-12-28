import type {PropertyOperationState} from "./property-operation-state.js";
import {isSandboxModuleNamespace} from "./module-namespace.js";
import type { Budget } from "./budget.js";
import type { SandboxCallContext, SandboxValue } from "./values.js";
import { guestProxyStates, withGuestProxyTrap } from "./guest-proxy.js";
import { sandboxIsExtensible } from "./guest-proxy-extensibility.js";
import { sandboxGetOwnPropertyDescriptor } from "./guest-proxy-descriptor.js";
import { invokeBuiltinClosure } from "./builtin-call.js";
import { objectProperties } from "./globals/object-array.js";
import { getSandboxPrototype, markDescriptorObject } from "./object-model.js";
import { isNumericTypedArray, isTypedArrayIndex } from "./typed-array.js";
import { assertSandboxDataDepth } from "../graph-depth.js";
import { isGuestHostObject, hasHostObjectMember } from "./host-capabilities.js";

export function sandboxHasProperty(
  value: SandboxValue, key: PropertyKey, budget: Budget, context?: SandboxCallContext, progress: PropertyOperationState = {phase:"init"}
): boolean | Promise<boolean> {
  if (!isGuestHostObject(value)) objectProperties(value);
  let current = (progress.lookup?.value ?? value) as object, depth = progress.lookup?.depth ?? 0;
  assertSandboxDataDepth(depth);
  for (;;) {
    if (progress.proxy !== undefined || guestProxyStates.has(current)) {
      if (progress.proxy === undefined) budget.visitNode();
      return withGuestProxyTrap(current, "has", budget, context, async ({ target, handler, trap }) => {
        if (trap === undefined) return sandboxHasProperty(target, key, budget, context, progress.child ??= {phase:"init"});
        if(progress.phase==="init") {
          if(await invokeBuiltinClosure(trap,[target,key as SandboxValue],budget,context,handler))return true;
          progress.phase="descriptor";
        }
        if(progress.phase==="descriptor") {
          const descriptor=await sandboxGetOwnPropertyDescriptor(target,key,budget,context,progress.child ??= {phase:"init"});
          progress.descriptor=Object.create(null);
          markDescriptorObject(progress.descriptor!);
          if(descriptor!==undefined)Object.defineProperty(progress.descriptor,"property",descriptor);
          delete progress.child;progress.phase="extensible";
        }
        const descriptor=Object.getOwnPropertyDescriptor(progress.descriptor!,"property");
        if (descriptor !== undefined && (!descriptor.configurable || !await sandboxIsExtensible(target, budget, context, progress.child ??= {phase:"init"})))
          throw new TypeError("Proxy cannot hide a protected target property.");
        return false;
      },progress);
    }
    if (isSandboxModuleNamespace(current)) return Reflect.has(current,key);
    if (isGuestHostObject(current)) {
      if (hasHostObjectMember(current, typeof key === "symbol" ? key : String(key))) return true;
    } else if (Object.getOwnPropertyDescriptor(objectProperties(current as SandboxValue), key) !== undefined) return true;
    // Integer-indexed objects do not consult prototypes for canonical numeric keys.
    if (isNumericTypedArray(current) && typeof key !== "symbol" && isTypedArrayIndex(String(key))) return false;
    const prototype = getSandboxPrototype(current, budget);
    if (prototype === null) return false;
    current = prototype;
    progress.lookup = {value: current as SandboxValue, depth: ++depth};
    budget.visitNode();
    assertSandboxDataDepth(depth);
  }
}
