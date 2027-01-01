import type { Budget } from "../budget.js";
import { createDataCheckpoint } from "../data-checkpoint.js";
import { finalizationRegistryStates } from "../finalization-registry-state.js";
import { getFunctionRealmPrototype } from "../function-realm.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import { registerBuiltinIdentities } from "../intrinsics.js";
import { createIntrinsicObject, getSandboxPrototype, materializeFunctionProperties, registerIntrinsicFunction, registerIntrinsicObject, setSandboxPrototype, storePrototype } from "../object-model.js";
import { reflectionMethods } from "../reflection-frame.js";
import type { PropertyOperationState } from "../property-operation-state.js";
import { retainValues } from "../resources.js";
import { createOwnedFinalizationRegistryState } from "../owned-finalization-registry.js";
import { canHoldWeakTarget } from "../weak-reference.js";
import { allocateProducedSandboxValue, createSandboxClosure, isSandboxClosure, measureSandboxData, type SandboxClosure, type SandboxValue } from "../values.js";

export function createFinalizationRegistryGlobal(realmBudget: Budget): SandboxClosure {
  const prototype = createIntrinsicObject();
  const constructor = createSandboxClosure({
    guest:true,sandbox:true,name:"FinalizationRegistry",length:1,
    call:() => { throw new TypeError("FinalizationRegistry requires new."); },
    construct:async ([callback],context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      if (!isSandboxClosure(callback)) throw new TypeError("Finalization cleanup must be callable.");
      let selected: SandboxValue;
      const release = retainValues(budget, () => [callback,selected]);
      try {
        const newTarget = context?.newTarget ?? constructor;
        selected = await sandboxGetProperty(newTarget,"prototype",newTarget,budget,context,undefined,
          context?.reflectionFrame?.property as PropertyOperationState | undefined);
        if (selected === null || typeof selected !== "object")
          selected = getFunctionRealmPrototype(newTarget,"FinalizationRegistry",prototype);
        const result = Object.create(null) as Record<string,SandboxValue>;
        // A fresh object cannot already occur in its prototype chain.
        storePrototype(result,selected);
        const state = createOwnedFinalizationRegistryState(callback,budget,context);
        finalizationRegistryStates.set(result,{state,callback});
        return allocateProducedSandboxValue(result,budget);
      } finally { release(); }
    }
  });
  reflectionMethods.set(constructor, "FinalizationRegistry.create");
  const register = createSandboxClosure({
    guest:true,sandbox:true,name:"register",length:2,
    call:([target,heldValue,token],context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const receiver = context?.thisValue;
      const entry = receiver !== null && typeof receiver === "object" ? finalizationRegistryStates.get(receiver) : undefined;
      if (entry === undefined) throw new TypeError("Incompatible FinalizationRegistry receiver.");
      if (!canHoldWeakTarget(target,budget)) throw new TypeError("Invalid finalization target.");
      if (Object.is(target,heldValue)) throw new TypeError("Finalization target and held value must differ.");
      if (token !== undefined && !canHoldWeakTarget(token,budget)) throw new TypeError("Invalid unregister token.");
      budget.allocateCollectionEntries(entry.state.cells.size + 1);
      entry.state.register(target,heldValue,token);
      createDataCheckpoint(budget,context)(receiver,3 + (budget.limits.dataSize === undefined ? 0 : measureSandboxData([heldValue])));
      return undefined;
    }
  });
  const unregister = createSandboxClosure({
    guest:true,sandbox:true,name:"unregister",length:1,
    call:([token],context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const receiver = context?.thisValue;
      const entry = receiver !== null && typeof receiver === "object" ? finalizationRegistryStates.get(receiver) : undefined;
      if (entry === undefined) throw new TypeError("Incompatible FinalizationRegistry receiver.");
      if (!canHoldWeakTarget(token,budget)) throw new TypeError("Invalid unregister token.");
      const frame = context?.reflectionFrame;
      const progress = (frame === undefined ? {index: 0, size: entry.state.cells.size}
        : frame.state ??= {index: 0, size: entry.state.cells.size}) as {index: number; size: number};
      while (progress.index < progress.size) {
        const cost = Math.min(progress.size - progress.index, Math.max(1, (budget.limits.maxSteps ?? Infinity) - budget.stepsUsed));
        budget.visitNode(cost);
        progress.index += cost;
      }
      return entry.state.unregister(token);
    }
  });
  reflectionMethods.set(unregister, "FinalizationRegistry.unregister");
  Object.defineProperty(materializeFunctionProperties(constructor),"prototype",{value:prototype,writable:false});
  Object.defineProperties(prototype,{
    constructor:{value:constructor,writable:true,configurable:true},
    register:{value:register,writable:true,configurable:true},
    unregister:{value:unregister,writable:true,configurable:true},
    [Symbol.toStringTag]:{value:"FinalizationRegistry",configurable:true}
  });
  setSandboxPrototype(prototype,getSandboxPrototype(Object.create(null),realmBudget));
  registerBuiltinIdentities(realmBudget,{FinalizationRegistry:constructor});
  for (const method of [constructor,register,unregister]) registerIntrinsicFunction(realmBudget,method);
  registerIntrinsicObject(realmBudget,prototype);
  return constructor;
}
