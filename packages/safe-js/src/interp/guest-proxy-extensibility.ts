import type {PropertyOperationState} from "./property-operation-state.js";
import type { Budget } from "./budget.js";
import type { SandboxCallContext, SandboxValue } from "./values.js";
import { guestProxyStates, withGuestProxyTrap } from "./guest-proxy.js";
import { invokeBuiltinClosure } from "./builtin-call.js";
import { objectProperties } from "./globals/object-array.js";
import { arrayBufferOptions } from "./array-buffer.js";
import { isSandboxSharedArrayBuffer } from "./shared-array-buffer.js";
import { isNumericTypedArray, typedArrayStorage, typedArrayViewLayouts } from "./typed-array.js";

export function sandboxIsExtensible(value: SandboxValue, budget: Budget, context?: SandboxCallContext, progress: PropertyOperationState = {phase:"init"}): boolean | Promise<boolean> {
  if (typeof value !== "object" || value === null || !guestProxyStates.has(value))
    return Object.isExtensible(objectProperties(value));
  if (progress.proxy === undefined) budget.visitNode();
  return withGuestProxyTrap(value, "isExtensible", budget, context, async ({ target, handler, trap }) => {
    if (trap === undefined) return sandboxIsExtensible(target, budget, context, progress.child ??= {phase:"init"});
    if(progress.phase==="init") {
      progress.result=Boolean(await invokeBuiltinClosure(trap,[target],budget,context,handler));progress.phase="target";
    }
    const result=progress.result as boolean;
    if (result !== await sandboxIsExtensible(target, budget, context, progress.child ??= {phase:"init"}))
      throw new TypeError("Proxy isExtensible result does not match its target.");
    return result;
  },progress);
}

export function sandboxPreventExtensions(value: SandboxValue, budget: Budget, context?: SandboxCallContext, progress: PropertyOperationState = {phase:"init"}): boolean | Promise<boolean> {
  if (isNumericTypedArray(value)) {
    const { buffer } = typedArrayStorage(value);
    if (arrayBufferOptions(buffer) !== undefined &&
      (!isSandboxSharedArrayBuffer(buffer) || typedArrayViewLayouts.get(value)?.length === undefined))
      return false;
  }
  if (typeof value !== "object" || value === null || !guestProxyStates.has(value))
    return Reflect.preventExtensions(objectProperties(value, true));
  if (progress.proxy === undefined) budget.visitNode();
  return withGuestProxyTrap(value, "preventExtensions", budget, context, async ({ target, handler, trap }) => {
    if (trap === undefined) return sandboxPreventExtensions(target, budget, context, progress.child ??= {phase:"init"});
    if (progress.phase === "init") {
      progress.result = Boolean(await invokeBuiltinClosure(trap, [target], budget, context, handler));
      progress.phase = "target";
    }
    const result = progress.result as boolean;
    if (result && await sandboxIsExtensible(target, budget, context, progress.child ??= {phase:"init"}))
      throw new TypeError("Proxy preventExtensions succeeded on an extensible target.");
    return result;
  }, progress);
}
