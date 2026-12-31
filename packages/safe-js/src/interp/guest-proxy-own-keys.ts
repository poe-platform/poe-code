import {isFatalSandboxError, resumableBudgetErrors, type Budget} from "./budget.js";
import { ownSandboxSymbolKeys, type SandboxCallContext, type SandboxValue } from "./values.js";
import { guestProxyStates, withGuestProxyTrap } from "./guest-proxy.js";
import { sandboxIsExtensible } from "./guest-proxy-extensibility.js";
import { sandboxGetOwnPropertyDescriptor } from "./guest-proxy-descriptor.js";
import { invokeBuiltinClosure } from "./builtin-call.js";
import { objectProperties } from "./globals/object-array.js";
import { sandboxNumber } from "./string-coercion.js";
import { retainValues } from "./resources.js";
import type {PropertyOperationState} from "./property-operation-state.js";

export function sandboxOwnKeys(
  value: SandboxValue, budget: Budget, context?: SandboxCallContext, progress: PropertyOperationState = {phase:"init"}
): Array<string | symbol> | Promise<Array<string | symbol>> {
  const properties = objectProperties(value);
  if (!guestProxyStates.has(value as object))
    return [...Object.getOwnPropertyNames(properties), ...ownSandboxSymbolKeys(value)];
  if (progress.proxy === undefined) budget.visitNode();
  return withGuestProxyTrap(value as object, "ownKeys", budget, context, async ({ target, handler, trap }) => {
    if (trap === undefined) return sandboxOwnKeys(target, budget, context, progress.child ??= {phase:"init"});
    const release = retainValues(budget, () => [progress, progress.fields, progress.keys, progress.targetKeys, progress.protectedKeys, progress.result]);
    try {
      if (progress.phase === "init") {
        progress.result = await invokeBuiltinClosure(trap, [target], budget, context, handler);
        if (progress.result === null || typeof progress.result !== "object") throw new TypeError("Proxy ownKeys must return an object.");
        progress.fields=progress.result as import("./values.js").SandboxObject; progress.keys=[]; progress.protectedKeys=[]; progress.phase="length";
      }
      if (progress.phase === "length") {
        const result=await context!.getProperty!(progress.result!, "length", context!.sourceReference, progress.child ??= {phase:"init"});
        delete progress.child; progress.result=result; progress.phase="length-number";
      }
      if (progress.phase === "length-number") {
        const coercion = {...context, stack:context!.stack, thisValue:context!.thisValue,
          getProperty: async(value:SandboxValue,key:PropertyKey) => {
            const result=await context!.getProperty!(value,key,context!.sourceReference,progress.child ??= {phase:"init"});
            delete progress.child;return result;
          }};
        const number = await sandboxNumber(progress.result, budget, coercion, false, progress.conversion ??= {phase:"exotic-get",index:0,hook:undefined});
        progress.length = Number.isNaN(number) || number <= 0 ? 0 : Math.min(Math.trunc(number), Number.MAX_SAFE_INTEGER);
        delete progress.conversion; progress.phase="entries";
      }
      // The trap's result remains reachable while its array-like entries are read.
      if (progress.phase === "entries") {
        try { budget.allocateArrayLength(progress.length!); }
        catch (error) {
          if (isFatalSandboxError(error) && error.budget === "arrayLength") resumableBudgetErrors.add(error);
          throw error;
        }
        for (let index=progress.keys!.length; index<progress.length!; index++) {
          if (progress.child === undefined) budget.visitNode();
          const key=await context!.getProperty!(progress.fields!,String(index),context!.sourceReference,progress.child ??= {phase:"init"});
          if(typeof key!=="string" && typeof key!=="symbol")throw new TypeError("Proxy ownKeys entries must be strings or symbols.");
          delete progress.child; progress.keys!.push(key);
        }
        if(new Set(progress.keys).size!==progress.keys!.length)throw new TypeError("Proxy ownKeys cannot contain duplicate keys.");
        progress.phase="extensible";
      }
      if(progress.phase==="extensible") {
        progress.extensible=await sandboxIsExtensible(target,budget,context,progress.child ??= {phase:"init"});
        delete progress.child; progress.phase="target-keys";
      }
      if(progress.phase==="target-keys") {
        progress.targetKeys=await sandboxOwnKeys(target,budget,context,progress.child ??= {phase:"init"});
        delete progress.child; progress.index=0; progress.phase="descriptors";
      }
      if (progress.phase === "descriptors") {
        for(;progress.index!<progress.targetKeys!.length;progress.index!++) {
          if (progress.child === undefined) budget.visitNode();
          const key=progress.targetKeys![progress.index!];
          const descriptor=await sandboxGetOwnPropertyDescriptor(target,key,budget,context,progress.child ??= {phase:"init"});
          delete progress.child;
          if(descriptor!==undefined && !descriptor.configurable)progress.protectedKeys!.push(key);
        }
        progress.phase="validate";progress.index=0;
      }
      const unique=new Set(progress.keys);
      const required=progress.extensible?progress.protectedKeys!:progress.targetKeys!;
      for(;progress.index!<required.length;progress.index!++) {
        budget.visitNode();if(!unique.has(required[progress.index!]))throw new TypeError("Proxy ownKeys omitted a protected target key.");
      }
      if(!progress.extensible && unique.size!==progress.targetKeys!.length)throw new TypeError("Proxy ownKeys added keys to a non-extensible target.");
      return progress.keys!;
    } finally {release();}
  },progress);
}
