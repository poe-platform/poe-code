import {isFatalHostError} from "../host-call.js";
import {isFatalSandboxError, resumableBudgetErrors, type Budget} from "../budget.js";
import {invokeBuiltinClosure} from "../builtin-call.js";
import {createDataCheckpoint} from "../data-checkpoint.js";
import {createCapturedException, createThrowCompletion, isCapturedException} from "../exceptions.js";
import {acquireSandboxIterator, closeIterator, readIteratorResult, restoreSandboxIterator, type IteratorAcquisition, type IteratorSnapshot, type SandboxIterator} from "../iteration.js";
import {getSandboxPrototype, setSandboxPrototype} from "../object-model.js";
import {sandboxGetProperty} from "../guest-proxy-get.js";
import type {PropertyOperationState} from "../property-operation-state.js";
import {reflectionMethods} from "../reflection-frame.js";
import {retainValues} from "../resources.js";
import {objectToPrimitive, sandboxString, type PrimitiveConversionState} from "../string-coercion.js";
import {allocateProducedSandboxValue, createSandboxClosure, createSandboxMap, defineOwnDataProperty, isSandboxClosure, measureSandboxData, type SandboxCallContext, type SandboxClosure, type SandboxMap, type SandboxObject, type SandboxValue} from "../values.js";

export function createGroupBy(realmBudget: Budget, keyMode: "property" | "identity") {
  const method = createSandboxClosure({
    guest: true, sandbox: true, name: "groupBy", length: 2,
    call: async ([items, callback], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      if (items === null || items === undefined) throw new TypeError("groupBy requires an iterable.");
      if (!isSandboxClosure(callback)) throw new TypeError("groupBy requires a callable callback.");
      const frame = context?.reflectionFrame;
      const initial = {phase: "init", index: 0};
      const state = (frame === undefined ? initial : frame.state ??= initial) as {
        phase: string; index: number; groups?: SandboxMap; result?: SandboxObject;
        entry?: SandboxValue; value?: SandboxValue; key?: SandboxValue; growth?: number;
        iterator?: IteratorSnapshot; acquisition?: IteratorAcquisition; property?: PropertyOperationState;
        conversion?: PrimitiveConversionState; failure?: SandboxValue; closeMethod?: SandboxClosure;
      };
      const callerContext: SandboxCallContext = {
        ...context, stack: context?.stack ?? [], thisValue: context?.thisValue,
        getProperty: context?.getProperty ?? ((value, key, _source, progress) => sandboxGetProperty(value, key, value, budget, bridge, undefined, progress))
      };
      const bridge: SandboxCallContext = {
        ...callerContext,
        getProperty: async (value, key, source, progress) => {
          const result = await callerContext.getProperty!(value, key, source, progress ?? (state.property ??= {phase: "init"}));
          if (progress === undefined) delete state.property;
          return result;
        },
        invokeClosure: callerContext.invokeClosure ?? ((callee, values, receiver, construct, newTarget) =>
          invokeBuiltinClosure(callee, values, budget, callerContext, receiver, construct, newTarget))
      };
      let iterator: SandboxIterator | undefined;
      let originalFailure: {error: unknown} | undefined;
      const release = retainValues(budget, () => [items, callback, iterator?.retainedValue, state.groups, state.result,
        state.entry, state.value, state.key, state.failure, state.closeMethod, state.property as SandboxValue,
        state.conversion as unknown as SandboxValue, state.acquisition as unknown as SandboxValue]);
      const checkpoint = createDataCheckpoint(budget, bridge);
      try {
        if (state.iterator !== undefined) iterator = await restoreSandboxIterator(state.iterator, budget, bridge);
        for (;;) {
          try {
            switch (state.phase) {
              case "init":
                state.groups = createSandboxMap([]);
                if (keyMode === "identity") setSandboxPrototype(state.groups, getSandboxPrototype(state.groups, budget), budget);
                else {
                  state.result = Object.create(null) as SandboxObject;
                  setSandboxPrototype(state.result, null, budget);
                }
                state.phase = "acquire";
                break;
              case "acquire":
                iterator = await acquireSandboxIterator(items, budget, bridge, false, undefined, state.acquisition ??= {});
                if (iterator === undefined) throw new TypeError("groupBy requires an iterable.");
                state.iterator = iterator.snapshot?.() ?? {kind: "unsupported"};
                delete state.acquisition;
                state.phase = "step";
                break;
              case "step":
                budget.visitNode();
                if (state.index >= Number.MAX_SAFE_INTEGER) throw new TypeError("groupBy input exceeds the maximum index.");
                state.phase = "next";
                break;
              case "next": {
                const next = await iterator!.next();
                if (typeof next !== "object" || next === null) throw new TypeError("Iterator result must be an object.");
                state.entry = next as unknown as SandboxValue;
                state.iterator = iterator!.snapshot?.() ?? {kind: "unsupported"};
                state.phase = "done";
                break;
              }
              case "done": {
                const done = (await readIteratorResult(iterator!, state.entry as unknown as IteratorResult<SandboxValue>, "done", bridge.invokeClosure, undefined, state.property ??= {phase: "init"})).value;
                delete state.property;
                if (done) {delete state.entry; delete state.iterator; state.phase = "finish";}
                else state.phase = "value";
                break;
              }
              case "value":
                state.value = (await readIteratorResult(iterator!, state.entry as unknown as IteratorResult<SandboxValue>, "value", bridge.invokeClosure, undefined, state.property ??= {phase: "init"})).value;
                delete state.property; delete state.entry;
                state.phase = "call";
                break;
              case "call":
                state.key = await invokeBuiltinClosure(callback, [state.value, state.index], budget, bridge, undefined);
                state.phase = keyMode === "property" ? "convert" : "append";
                break;
              case "convert":
                if (typeof state.key === "string" || typeof state.key === "symbol") {state.phase = "append"; break;}
                if (state.key !== null && typeof state.key === "object")
                  state.key = await objectToPrimitive(state.key, budget, bridge, new Set(), "string", false,
                    state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
                delete state.conversion;
                state.phase = "key-admit";
                break;
              case "key-admit":
                state.key = typeof state.key === "symbol" ? state.key : await sandboxString(state.key, budget, bridge);
                state.phase = "append";
                break;
              case "append": {
                const groups = state.groups!;
                let group = groups.entries.get(state.key) as SandboxValue[] | undefined;
                const added = group === undefined;
                if (group === undefined) {
                  budget.visitNode();
                  budget.allocateCollectionEntries(groups.entries.size + 1);
                  group = [];
                  const prototype = getSandboxPrototype(group, budget);
                  if (prototype !== null) setSandboxPrototype(group, prototype, budget);
                  groups.entries.set(state.key, group);
                  // The result is private until completion; install each group once as it is created.
                  if (state.result !== undefined) defineOwnDataProperty(state.result, state.key as string | symbol, group);
                }
                budget.allocateArrayLength(group.length + 1);
                group.push(state.value);
                state.growth = 1 + (added ? 2 : 0) +
                  (budget.limits.dataSize === undefined ? 0 : measureSandboxData(added ? [state.key, state.value] : [state.value]));
                delete state.value; delete state.key;
                state.index++;
                state.phase = "check";
                break;
              }
              case "check":
                checkpoint(state.groups, state.growth);
                delete state.growth;
                state.phase = "step";
                break;
              case "finish":
                checkpoint(state.groups, 0, true);
                return allocateProducedSandboxValue(state.result ?? state.groups!, budget);
              case "close-method":
                if (state.iterator?.kind === "guest") {
                  const method = await bridge.getProperty!(state.iterator.value, "return");
                  if (method === null || method === undefined) state.phase = "throw";
                  else {
                    if (!isSandboxClosure(method)) throw new TypeError("Iterator return must be callable.");
                    state.closeMethod = method;
                    state.phase = "close";
                  }
                } else {await closeIterator(iterator!, true); state.phase = "throw";}
                break;
              case "close":
                await invokeBuiltinClosure(state.closeMethod!, [], budget, bridge, (state.iterator as Extract<IteratorSnapshot, {kind: "guest"}>).value);
                delete state.closeMethod;
                state.phase = "throw";
                break;
              case "throw":
                throw originalFailure === undefined ? createCapturedException(state.failure, context?.stack ?? [], true) : originalFailure.error;
              default: throw new TypeError("Invalid groupBy phase.");
            }
          } catch (caught) {
            const error = isCapturedException(caught) && (isFatalSandboxError(caught.reason) || isFatalHostError(caught.reason)) ? caught.reason : caught;
            if (frame !== undefined && state.phase === "key-admit" && isFatalSandboxError(error) && error.budget === "stringLength") {
              resumableBudgetErrors.add(error);
              throw error;
            }
            if (state.phase === "throw" || frame !== undefined && isFatalSandboxError(error) && error.budget === "steps") throw error;
            if (state.phase === "close-method" || state.phase === "close") {
              if (isFatalSandboxError(error) || isFatalHostError(error)) throw error;
              delete state.property; delete state.closeMethod;
              state.phase = "throw";
              continue;
            }
            if (iterator === undefined || !["step", "call", "convert", "key-admit", "append", "check"].includes(state.phase)) throw error;
            if (isFatalSandboxError(error) || isFatalHostError(error)) {
              try {await closeIterator(iterator, true);} catch { /* Preserve the original fatal error. */ }
              throw error;
            }
            originalFailure = {error};
            state.failure = createThrowCompletion(error, budget, context?.stack ?? []).value;
            delete state.property; delete state.entry; delete state.key; delete state.value; delete state.conversion; delete state.growth;
            state.phase = "close-method";
          }
        }
      } finally {release();}
    }
  });
  reflectionMethods.set(method, keyMode === "property" ? "Object.groupBy" : "Map.groupBy");
  return method;
}
