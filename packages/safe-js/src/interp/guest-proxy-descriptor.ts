import type {PropertyOperationState} from "./property-operation-state.js";
import type { Budget } from "./budget.js";
import type { SandboxCallContext, SandboxValue } from "./values.js";
import { guestProxyStates, withGuestProxyTrap } from "./guest-proxy.js";
import { sandboxIsExtensible } from "./guest-proxy-extensibility.js";
import { invokeBuiltinClosure } from "./builtin-call.js";
import { objectProperties, propertyDescriptor } from "./globals/object-array.js";
import { retainValues } from "./resources.js";
import { markDescriptorObject } from "./object-model.js";

export function sandboxGetOwnPropertyDescriptor(
  value: SandboxValue, key: PropertyKey, budget: Budget, context?: SandboxCallContext, progress: PropertyOperationState = {phase:"init"}
): PropertyDescriptor | undefined | Promise<PropertyDescriptor | undefined> {
  const properties = objectProperties(value);
  if (!guestProxyStates.has(value as object)) return Object.getOwnPropertyDescriptor(properties, key);
  if (progress.proxy === undefined) budget.visitNode();
  return withGuestProxyTrap(value as object, "getOwnPropertyDescriptor", budget, context, async ({ target, handler, trap }) => {
    if(trap===undefined)return sandboxGetOwnPropertyDescriptor(target,key,budget,context,progress.child ??= {phase:"init"});
    const release=retainValues(budget,()=>[progress]);
    try {
      if(progress.phase==="init") {
        progress.result=await invokeBuiltinClosure(trap,[target,key as SandboxValue],budget,context,handler);
        if(progress.result!==undefined && (progress.result===null || typeof progress.result!=="object"))
          throw new TypeError("Proxy descriptor must be an object or undefined.");
        progress.phase="target";
      }
      if(progress.phase==="target") {
        const descriptor=await sandboxGetOwnPropertyDescriptor(target,key,budget,context,progress.child ??= {phase:"init"});
        progress.descriptor=Object.create(null);
        markDescriptorObject(progress.descriptor!);
        if(descriptor!==undefined)Object.defineProperty(progress.descriptor,"property",descriptor);
        delete progress.child;progress.phase="extensible";
      }
      const targetDescriptor=Object.getOwnPropertyDescriptor(progress.descriptor!,"property");
      if(progress.result===undefined) {
        if(targetDescriptor===undefined)return undefined;
        if(!targetDescriptor.configurable || !await sandboxIsExtensible(target,budget,context,progress.child ??= {phase:"init"}))
          throw new TypeError("Proxy cannot hide a protected target property.");
        return undefined;
      }
      if(progress.phase==="extensible") {
        progress.extensible=await sandboxIsExtensible(target,budget,context,progress.child ??= {phase:"init"});
        delete progress.child;progress.phase="descriptor";
      }
      const descriptor=await propertyDescriptor(progress.result,budget,context,progress.child ??= {phase:"has"});
      const complete=Object.getOwnPropertyDescriptor(Object.defineProperty(Object.create(null),key,descriptor),key)!;
      const scratch=Object.create(null);
      if(targetDescriptor!==undefined)Object.defineProperty(scratch,key,targetDescriptor);
      if(!progress.extensible)Object.preventExtensions(scratch);
      if(!Reflect.defineProperty(scratch,key,complete))throw new TypeError("Proxy descriptor is incompatible with its target.");
      if(!complete.configurable && (targetDescriptor===undefined || targetDescriptor.configurable ||
        ("writable" in complete && !complete.writable && targetDescriptor.writable)))
        throw new TypeError("Proxy cannot report a target property as newly frozen.");
      return complete;
    } finally {release();}
  },progress);
}
