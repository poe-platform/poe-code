import type {Budget} from "../budget.js";
import {invokeBuiltinClosure} from "../builtin-call.js";
import {createDataCheckpoint} from "../data-checkpoint.js";
import {closeIterator, getSandboxIteratorFromMethod, readIteratorResult, restoreSandboxIterator, type IteratorAcquisition, type IteratorSnapshot, type SandboxIterator} from "../iteration.js";
import {sandboxGetProperty} from "../guest-proxy-get.js";
import {getSandboxPrototype, setSandboxPrototype} from "../object-model.js";
import {retainValues} from "../resources.js";
import {sandboxNumber, type PrimitiveConversionState} from "../string-coercion.js";
import {enterKeyedCollectionCallback} from "../methods/collection-callback.js";
import {reflectionMethods} from "../reflection-frame.js";
import type {PropertyOperationState} from "../property-operation-state.js";
import {allocateProducedSandboxValue, createSandboxClosure, createSandboxSet, isSandboxClosure, isSandboxSet, measureSandboxData, type SandboxCallContext, type SandboxClosure, type SandboxSet, type SandboxValue} from "../values.js";

export const setOperationNames = ["union", "intersection", "difference", "symmetricDifference", "isSubsetOf", "isSupersetOf", "isDisjointFrom"] as const;

export function createSetOperation(name: typeof setOperationNames[number], realmBudget: Budget) {
  const method = createSandboxClosure({
    guest: true, sandbox: true, name, length: 1,
    call: async ([other], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const receiver = context?.thisValue;
      if (!isSandboxSet(receiver)) throw new TypeError(`Set.prototype.${name} requires a Set receiver.`);
      if (typeof other !== "object" || other === null) throw new TypeError("Expected a set-like object.");
      const initial = {phase: "size"};
      const state = (context?.reflectionFrame === undefined ? initial : context.reflectionFrame.state ??= initial) as {
        phase: string; result?: SandboxSet; size?: number; value?: SandboxValue; has?: SandboxValue; keys?: SandboxValue;
        visitReceiver?: boolean; pending?: SandboxSet; found?: boolean; answer?: boolean; growth?: number;
        iterator?: IteratorSnapshot; acquisition?: IteratorAcquisition; entry?: SandboxValue; closeMethod?: SandboxClosure;
        property?: PropertyOperationState; conversion?: PrimitiveConversionState;
      };
      state.result ??= createSandboxSet();
      setSandboxPrototype(state.result, getSandboxPrototype(state.result, budget), budget);
      const caller: SandboxCallContext = {
        ...context, stack: context?.stack ?? [], thisValue: receiver,
        getProperty: context?.getProperty ?? ((value, key, _source, progress) => sandboxGetProperty(value, key, value, budget, bridge, undefined, progress))
      };
      const bridge: SandboxCallContext = {
        ...caller,
        getProperty: async (value, key, source, progress) => {
          const result = await caller.getProperty!(value, key, source, progress ?? (state.property ??= {phase: "init"}));
          if (progress === undefined) delete state.property;
          return result;
        },
        invokeClosure: caller.invokeClosure ?? ((callee, args, receiver, construct, newTarget) => invokeBuiltinClosure(callee, args, budget, caller, receiver, construct, newTarget))
      };
      let iterator: SandboxIterator | undefined;
      let cursor: ReturnType<typeof enterKeyedCollectionCallback> | undefined;
      const release = retainValues(budget, () => [receiver, other, state as unknown as SandboxValue, iterator?.retainedValue]);
      const checkpoint = createDataCheckpoint(budget, bridge);
      try {
        if (state.iterator !== undefined) iterator = await restoreSandboxIterator(state.iterator, budget, bridge);
        if (state.pending !== undefined && state.phase !== "copy-init" && state.phase !== "cursor-init")
          cursor = enterKeyedCollectionCallback(state.phase.startsWith("copy-") || name !== "difference" ? receiver : state.result, [], budget, state.pending);
        for (;;) {
          switch (state.phase) {
            case "size":
              state.value = await bridge.getProperty!(other, "size");
              state.phase = "number";
              break;
            case "number": {
              const number = await sandboxNumber(state.value, budget, bridge, false, state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
              delete state.conversion; delete state.value;
              if (Number.isNaN(number)) throw new TypeError("Invalid set-like size.");
              state.size = Math.trunc(number);
              if (state.size < 0) throw new RangeError("Negative set-like size.");
              state.phase = "has";
              break;
            }
            case "has":
              state.has = await bridge.getProperty!(other, "has");
              if (!isSandboxClosure(state.has)) throw new TypeError("Set-like has must be callable.");
              state.phase = "keys";
              break;
            case "keys":
              state.keys = await bridge.getProperty!(other, "keys");
              if (!isSandboxClosure(state.keys)) throw new TypeError("Set-like keys must be callable.");
              state.phase = "choose";
              break;
            case "choose":
              if (name === "isSubsetOf" && receiver.values.size > state.size! || name === "isSupersetOf" && receiver.values.size < state.size!) {
                state.answer = false; state.phase = "finish"; break;
              }
              state.visitReceiver = name === "isSubsetOf" ||
                (name === "intersection" || name === "difference" || name === "isDisjointFrom") && receiver.values.size <= state.size!;
              state.phase = name === "union" || name === "symmetricDifference" ? "acquire-first"
                : name === "difference" ? "copy-init" : state.visitReceiver ? "cursor-init" : "acquire";
              break;
            case "acquire-first":
            case "acquire":
              iterator = await getSandboxIteratorFromMethod(other, state.keys, budget, bridge, false, undefined, state.acquisition ??= {});
              state.iterator = iterator.snapshot?.() ?? {kind: "unsupported"};
              delete state.acquisition;
              state.phase = state.phase === "acquire-first" ? "copy-init" : "step";
              break;
            case "copy-init":
            case "cursor-init": {
              const target = state.phase === "cursor-init" && name === "difference" ? state.result : receiver;
              cursor = enterKeyedCollectionCallback(target, target.values, budget, state.pending ??= createSandboxSet());
              state.phase = state.phase === "copy-init" ? "copy-next" : "cursor-next";
              break;
            }
            case "copy-next":
            case "cursor-next": {
              const next = cursor!.next();
              if (next.done) {
                cursor!.leave(); cursor = undefined; delete state.pending;
                if (state.phase === "copy-next") state.phase = state.visitReceiver ? "cursor-init" : iterator === undefined ? "acquire" : "step";
                else state.phase = "finish";
              } else {state.value = next.value; state.phase = state.phase === "copy-next" ? "copy-add" : "has-call";}
              break;
            }
            case "has-call":
              state.found = Boolean(await invokeBuiltinClosure(state.has as SandboxClosure, [state.value], budget, bridge, other));
              state.phase = "has-apply";
              break;
            case "has-apply":
              if (name === "isSubsetOf" && !state.found || name === "isDisjointFrom" && state.found) {
                state.answer = false; state.phase = "finish";
              } else if (name === "intersection" && state.found) state.phase = "cursor-add";
              else {
                if (name === "difference" && state.found) state.result.values.delete(state.value);
                delete state.value; state.phase = "cursor-next";
              }
              delete state.found;
              break;
            case "step": budget.visitNode(); state.phase = "next"; break;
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
              state.phase = "apply";
              break;
            case "apply": {
              const found = receiver.values.has(state.value);
              if (name === "isSupersetOf" && !found || name === "isDisjointFrom" && found) state.phase = "close-method";
              else if (name === "union" || name === "intersection" && found || name === "symmetricDifference" && !found) state.phase = "iterator-add";
              else {
                if (name === "difference" || name === "symmetricDifference" && found) state.result.values.delete(state.value);
                delete state.value; state.phase = "step";
              }
              break;
            }
            case "copy-add":
            case "cursor-add":
            case "iterator-add":
              budget.visitNode();
              state.growth = 0;
              if (!state.result.values.has(state.value)) {
                budget.allocateCollectionEntries(state.result.values.size + 1);
                state.result.values.add(state.value);
                state.growth = 1 + (budget.limits.dataSize === undefined ? 0 : measureSandboxData([state.value]));
              }
              delete state.value;
              state.phase = state.phase === "copy-add" ? "copy-check" : state.phase === "cursor-add" ? "cursor-check" : "iterator-check";
              break;
            case "copy-check":
            case "cursor-check":
            case "iterator-check":
              checkpoint(state.result, state.growth);
              delete state.growth;
              state.phase = state.phase === "copy-check" ? "copy-next" : state.phase === "cursor-check" ? "cursor-next" : "step";
              break;
            case "close-method":
              if (state.iterator?.kind === "guest") {
                const method = await bridge.getProperty!(state.iterator.value, "return");
                if (method === null || method === undefined) {state.answer = false; state.phase = "finish";}
                else {
                  if (!isSandboxClosure(method)) throw new TypeError("Iterator return must be callable.");
                  state.closeMethod = method; state.phase = "close";
                }
              } else {await closeIterator(iterator!); state.answer = false; state.phase = "finish";}
              break;
            case "close": {
              const result = await invokeBuiltinClosure(state.closeMethod!, [], budget, bridge, (state.iterator as Extract<IteratorSnapshot, {kind: "guest"}>).value);
              if (typeof result !== "object" || result === null) throw new TypeError("Iterator return result must be an object.");
              delete state.closeMethod;
              state.answer = false; state.phase = "finish";
              break;
            }
            case "finish":
              if (name === "isSubsetOf" || name === "isSupersetOf" || name === "isDisjointFrom") return state.answer ?? true;
              checkpoint(state.result, 0, true);
              return allocateProducedSandboxValue(state.result, budget);
            default: throw new TypeError("Invalid Set operation phase.");
          }
        }
      } finally {cursor?.leave(); release();}
    }
  });
  reflectionMethods.set(method, `Set.${name}`);
  return method;
}
