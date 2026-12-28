import type { PropertyOperationState } from "./property-operation-state.js";
import type { Budget } from "./budget.js";
import type { SandboxCallContext, SandboxValue } from "./values.js";
import { guestProxyStates, withGuestProxyTrap } from "./guest-proxy.js";
import { sandboxIsExtensible } from "./guest-proxy-extensibility.js";
import { sandboxGetOwnPropertyDescriptor } from "./guest-proxy-descriptor.js";
import { invokeBuiltinClosure } from "./builtin-call.js";
import { objectProperties } from "./globals/object-array.js";

export function sandboxDeleteProperty(
  value: SandboxValue, key: PropertyKey, budget: Budget, context?: SandboxCallContext,
  progress: PropertyOperationState = {phase:"init"}
): boolean | Promise<boolean> {
  const properties = objectProperties(value, true);
  if (!guestProxyStates.has(value as object)) return Reflect.deleteProperty(properties, key);
  if (progress.proxy === undefined) budget.visitNode();
  return withGuestProxyTrap(value as object, "deleteProperty", budget, context, async ({ target, handler, trap }) => {
    if (trap === undefined) return sandboxDeleteProperty(target, key, budget, context, progress.child ??= {phase:"init"});
    if (progress.phase === "init") {
      progress.result = Boolean(await invokeBuiltinClosure(trap, [target, key as SandboxValue], budget, context, handler));
      progress.phase = "descriptor";
    }
    if (!progress.result) return false;
    if (progress.phase === "descriptor") {
      const descriptor = await sandboxGetOwnPropertyDescriptor(target, key, budget, context, progress.child ??= {phase:"init"});
      if (descriptor === undefined) return true;
      if (!descriptor.configurable) throw new TypeError("Proxy cannot report a protected target property as deleted.");
      delete progress.child;
      progress.phase = "extensible";
    }
    if (!await sandboxIsExtensible(target, budget, context, progress.child ??= {phase:"init"}))
      throw new TypeError("Proxy cannot report a protected target property as deleted.");
    return true;
  }, progress);
}
