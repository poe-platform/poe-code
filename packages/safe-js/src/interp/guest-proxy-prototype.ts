import type { PropertyOperationState } from "./property-operation-state.js";
import type { Budget } from "./budget.js";
import type { SandboxCallContext, SandboxValue } from "./values.js";
import { guestProxyStates, withGuestProxyTrap } from "./guest-proxy.js";
import { sandboxIsExtensible } from "./guest-proxy-extensibility.js";
import { invokeBuiltinClosure } from "./builtin-call.js";
import { objectProperties } from "./globals/object-array.js";
import { getSandboxPrototype, setSandboxPrototype } from "./object-model.js";
import { retainValues } from "./resources.js";
import { isGuestHostObject } from "./host-capabilities.js";

export function sandboxGetPrototypeOf(value: SandboxValue, budget: Budget, context?: SandboxCallContext, progress: PropertyOperationState = {phase:"init"}): SandboxValue | Promise<SandboxValue> {
  if (!isGuestHostObject(value)) objectProperties(value);
  if (!guestProxyStates.has(value as object)) return getSandboxPrototype(value as object, budget) as SandboxValue;
  if (progress.proxy === undefined) budget.visitNode();
  return withGuestProxyTrap(value as object, "getPrototypeOf", budget, context, async ({ target, handler, trap }) => {
    if (trap === undefined) return sandboxGetPrototypeOf(target, budget, context, progress.child ??= {phase:"init"});
    if (progress.phase === "init") {
      progress.result = await invokeBuiltinClosure(trap, [target], budget, context, handler);
      progress.phase = "extensible";
    }
    const result = progress.result;
    if (result !== null && typeof result !== "object") throw new TypeError("Proxy prototype must be an object or null.");
    const release = retainValues(budget, () => [result]);
    try {
      if (progress.phase === "extensible") {
        progress.extensible = await sandboxIsExtensible(target, budget, context, progress.child ??= {phase:"init"});
        delete progress.child;
        progress.phase = "prototype";
      }
      if (!progress.extensible && result !== await sandboxGetPrototypeOf(target, budget, context, progress.child ??= {phase:"init"}))
        throw new TypeError("Proxy prototype does not match its non-extensible target.");
      return result;
    } finally {
      release();
    }
  }, progress);
}

export function sandboxSetPrototypeOf(value: SandboxValue, prototype: SandboxValue, budget: Budget, context?: SandboxCallContext, progress: PropertyOperationState = {phase:"init"}): boolean | Promise<boolean> {
  objectProperties(value, true);
  if (prototype !== null) objectProperties(prototype);
  if (!guestProxyStates.has(value as object)) return setSandboxPrototype(value as object, prototype as object | null, budget, false, progress.lookup ??= {});
  if (progress.proxy === undefined) budget.visitNode();
  const release = retainValues(budget, () => [prototype]);
  return withGuestProxyTrap(value as object, "setPrototypeOf", budget, context, async ({ target, handler, trap }) => {
    if (trap === undefined) return sandboxSetPrototypeOf(target, prototype, budget, context, progress.child ??= {phase:"init"});
    if (progress.phase === "init") {
      progress.result = Boolean(await invokeBuiltinClosure(trap, [target, prototype], budget, context, handler));
      progress.phase = "extensible";
    }
    if (!progress.result) return false;
    if (progress.phase === "extensible") {
      progress.extensible = await sandboxIsExtensible(target, budget, context, progress.child ??= {phase:"init"});
      delete progress.child;
      progress.phase = "prototype";
    }
    if (!progress.extensible && prototype !== await sandboxGetPrototypeOf(target, budget, context, progress.child ??= {phase:"init"}))
      throw new TypeError("Proxy cannot change its non-extensible target's prototype.");
    return true;
  }, progress).finally(release);
}
