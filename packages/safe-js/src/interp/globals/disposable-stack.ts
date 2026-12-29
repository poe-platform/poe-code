import {isFatalHostError} from "../host-call.js";
import { isFatalSandboxError, type Budget } from "../budget.js";
import { getFunctionRealmPrototype } from "../function-realm.js";
import { accessorAdapter, readPropertyDescriptor } from "../accessors.js";
import { invokeBuiltinClosure } from "../builtin-call.js";
import { createDataCheckpoint } from "../data-checkpoint.js";
import { disposableStackStates, type DisposableStackState, type DisposableResource } from "../disposable-stack.js";
import { createSubsetErrorValue, createThrowCompletion } from "../exceptions.js";
import { registerBuiltinIdentities } from "../intrinsics.js";
import { createIntrinsicObject, getSandboxPropertyDescriptor, getSandboxPrototype, materializeFunctionProperties, registerIntrinsicFunction, registerIntrinsicObject, setSandboxPrototype, storePrototype } from "../object-model.js";
import { retainValues } from "../resources.js";
import { reflectionMethods } from "../reflection-frame.js";
import type { PropertyOperationState } from "../property-operation-state.js";
import { wellKnownSymbols } from "../symbols.js";
import { createSandboxClosure, isSandboxClosure, type SandboxCallContext, type SandboxClosure, type SandboxObject, type SandboxValue } from "../values.js";

export function createDisposableStackGlobal(realmBudget: Budget): SandboxClosure {
  const prototype: SandboxObject = createIntrinsicObject();
  setSandboxPrototype(prototype, getSandboxPrototype(Object.create(null), realmBudget));
  const constructor: SandboxClosure = createSandboxClosure({
    guest: true, sandbox: true, name: "DisposableStack", length: 0,
    call: () => { throw new TypeError("DisposableStack requires new."); },
    construct: async (_args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const target = context?.newTarget ?? constructor;
      const candidate = await read(target, "prototype", context);
      const parent = candidate !== null && typeof candidate === "object" ? candidate
        : getFunctionRealmPrototype(target, "DisposableStack", prototype);
      const instance: SandboxObject = Object.create(null);
      disposableStackStates.set(instance, { disposed: false, active: false, resources: [] });
      storePrototype(instance, parent !== null && typeof parent === "object" ? parent : prototype);
      createDataCheckpoint(budget, context)(instance, 0, true);
      return instance;
    }
  });
  reflectionMethods.set(constructor, "DisposableStack.create");
  Object.defineProperty(materializeFunctionProperties(constructor), "prototype", { value: prototype, writable: false });
  Object.defineProperties(prototype, {
    constructor: { value: constructor, writable: true, configurable: true },
    [Symbol.toStringTag]: { value: "DisposableStack", configurable: true },
    disposed: { get: accessorAdapter(createSandboxClosure({
      guest: true, sandbox: true, name: "get disposed", length: 0,
      call: (_args, context) => requireState(context?.thisValue).disposed
    }), "get"), configurable: true }
  });
  for (const name of ["use", "adopt", "defer", "move", "dispose"] as const) {
    const method = createSandboxClosure({
      guest: true, sandbox: true, name, length: name === "adopt" ? 2 : name === "move" || name === "dispose" ? 0 : 1,
      call: async (args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const receiver = context?.thisValue;
        const state = requireState(receiver);
        if (name === "dispose") {
          const frame = context?.reflectionFrame;
          const restored = frame?.state as {failed: boolean; failure: SandboxValue; current?: DisposableResource} | undefined;
          if (state.disposed && restored === undefined) return undefined;
          state.disposed = true;
          state.active = true;
          const progress = restored ?? {failed: false, failure: undefined, current: undefined};
          if (frame !== undefined) {frame.state = progress; state.activeFrame = frame;}
          const release = retainValues(budget, () => [receiver, progress]);
          let interrupted = false;
          try {
            while ((progress.current ??= state.resources.pop()) !== undefined) {
              const current = progress.current;
              if (frame?.call === undefined) budget.visitNode();
              try {
                await invokeBuiltinClosure(current.method, current.args, budget, context, current.receiver);
              } catch (error) {
                if (isFatalSandboxError(error) || isFatalHostError(error)) throw error;
                const thrown = createThrowCompletion(error, budget, context?.stack ?? []).value;
                if (progress.failed) {
                  const combined = createSubsetErrorValue("SuppressedError", undefined, context?.stack ?? [], budget);
                  Object.defineProperties(combined, {
                    error: { value: thrown, writable: true, configurable: true },
                    suppressed: { value: progress.failure, writable: true, configurable: true }
                  });
                  progress.failure = combined;
                } else { progress.failed = true; progress.failure = thrown; }
              }
              delete progress.current;
            }
            if (progress.failed) throw progress.failure;
            return undefined;
          } catch (error) {
            interrupted = isFatalSandboxError(error) && error.budget === "steps";
            throw error;
          } finally { state.active = false; if (!interrupted) delete state.activeFrame; release(); }
        }
        const frame = name === "use" ? context?.reflectionFrame : undefined;
        const restored = frame?.state as {resources: DisposableResource[]} | undefined;
        if (restored === undefined && state.disposed) throw new ReferenceError("DisposableStack is already disposed.");
        if (name === "move") {
          const moved: SandboxObject = Object.create(null);
          disposableStackStates.set(moved, { disposed: false, active: false, resources: state.resources });
          storePrototype(moved, prototype);
          state.resources = [];
          state.disposed = true;
          createDataCheckpoint(budget, context)(moved, 0, true);
          return moved;
        }
        const value = args[0];
        if (name === "use" && (value === null || value === undefined)) return value;
        if (name === "use" && typeof value !== "object") throw new TypeError("Disposable resource must be an object.");
        const resources = restored?.resources ?? state.resources;
        if (frame !== undefined) frame.state ??= {resources};
        const method = name === "use" ? await read(value, wellKnownSymbols.dispose, context) : args[name === "adopt" ? 1 : 0];
        if (!isSandboxClosure(method)) throw new TypeError("Disposer must be callable.");
        resources.push({ method, receiver: name === "use" ? value : undefined, args: name === "adopt" ? [value] : [] });
        createDataCheckpoint(budget, context)(receiver, 0, true);
        return name === "defer" ? undefined : value;
      }
    });
    if (name === "use") reflectionMethods.set(method, "DisposableStack.use");
    if (name === "dispose") reflectionMethods.set(method, "DisposableStack.dispose");
    Object.defineProperty(prototype, name, { value: method, writable: true, configurable: true });
    if (name === "dispose") Object.defineProperty(prototype, wellKnownSymbols.dispose, { value: method, writable: true, configurable: true });
  }
  registerBuiltinIdentities(realmBudget, { DisposableStack: constructor });
  registerIntrinsicFunction(realmBudget, constructor);
  registerIntrinsicObject(realmBudget, prototype);
  return constructor;

  async function read(value: SandboxValue, key: PropertyKey, context?: SandboxCallContext): Promise<SandboxValue> {
    if (context?.getProperty !== undefined) return context.getProperty(value, key, context.sourceReference,
      context.reflectionFrame?.property as PropertyOperationState | undefined);
    const descriptor = getSandboxPropertyDescriptor(value, key, realmBudget);
    return descriptor === undefined ? undefined : readPropertyDescriptor(descriptor, value, context);
  }
}

function requireState(receiver: SandboxValue): DisposableStackState {
  const state = receiver !== null && typeof receiver === "object" ? disposableStackStates.get(receiver) : undefined;
  if (state === undefined) throw new TypeError("DisposableStack method requires a branded receiver.");
  return state;
}
