import {sandboxString} from "../string-coercion.js";
import {isFatalHostError} from "../host-call.js";
import { isFatalSandboxError, type Budget } from "../budget.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import { invokeBuiltinClosure } from "../builtin-call.js";
import { createDataCheckpoint } from "../data-checkpoint.js";
import {createThrowCompletion} from "../exceptions.js";
import {createIteratorConsumerState, iteratorConsumerMethods, type IteratorConsumerState} from "../iterator-consumer-state.js";
import { registerBuiltinIdentities } from "../intrinsics.js";
import { getSandboxPrototype, registerIntrinsicObject, setSandboxPrototype } from "../object-model.js";
import { retainValues } from "../resources.js";
import { createSandboxClosure, isSandboxClosure, type SandboxCallContext, type SandboxClosure, type SandboxObject, type SandboxValue } from "../values.js";

export function installIteratorConsumers(prototype: SandboxObject,realmBudget: Budget): void {
  for (const name of ["toArray","reduce","forEach","some","every","find","includes","join"] as const) {
    const closure = createSandboxClosure({
      guest:true,sandbox:true,name,length:name === "toArray" ? 0 : 1,
      call:async (args,context)=>{
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const receiver=context?.thisValue;
        if (receiver === null || typeof receiver !== "object") throw new TypeError("Iterator consumer requires an object.");
        const caller: SandboxCallContext = {
          ...context, stack: context?.stack ?? [], thisValue: receiver,
          getProperty: context?.getProperty ?? ((value,key)=>sandboxGetProperty(value,key,value,budget,bridge))
        };
        const bridge: SandboxCallContext = {
          ...caller,
          invokeClosure: context?.invokeClosure ?? ((callee,args,target,construct,newTarget)=>
            invokeBuiltinClosure(callee,args,budget,caller,target,construct,newTarget))
        };
        context=bridge;
        const state = context.iteratorConsumer === undefined ? createIteratorConsumerState(name, receiver, args)
          : context.iteratorConsumer as unknown as IteratorConsumerState;
        const values = state.values as SandboxValue[];
        if (name === "toArray" && state.phase === "validate") {
          const prototype=getSandboxPrototype(values,budget);
          if (prototype !== null) setSandboxPrototype(values,prototype,budget);
        }
        const release=retainValues(budget,()=>[state as unknown as SandboxValue]);
        const checkpoint=createDataCheckpoint(budget,context);
        const close = (value: SandboxValue, throwing = false) => {
          state.completion = value;
          state.throwing = throwing;
          state.phase = "close-method";
        };
        try {
          for (;;) {
            if (!state.visited) {budget.visitNode(); state.visited = true;}
            switch (state.phase) {
              case "validate": {
                if (name === "join") {
                  state.accumulator = "";
                  state.phase = "separator";
                  break;
                }
                const toSkip = args[1] === undefined ? 0 : args[1];
                const error = name === "includes"
                  ? typeof toSkip !== "number" || (toSkip !== Infinity && toSkip !== -Infinity && !Number.isInteger(toSkip))
                    ? new TypeError("Skipped elements must be an integral number.")
                    : toSkip < 0 || (Number.isFinite(toSkip) && toSkip > Number.MAX_SAFE_INTEGER)
                      ? new RangeError("Skipped elements must be nonnegative and at most the maximum safe integer, or Infinity.") : undefined
                  : name !== "toArray" && !isSandboxClosure(state.callback) ? new TypeError("Iterator callback must be callable.") : undefined;
                if (error !== undefined) close(createThrowCompletion(error, budget, context.stack).value, true);
                else {
                  state.phase = "next-method";
                }
                break;
              }
              case "separator":
              case "join-value": {
                const separator = state.phase === "separator";
                const value = separator ? state.callback : state.value;
                try {
                  const converted = value === undefined && separator ? "," : !separator && (value === null || value === undefined) ? ""
                    : await sandboxString(value, budget, context, new Set(), state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
                  delete state.conversion;
                  if (separator) state.callback = converted;
                  else state.accumulator = budget.allocateString((state.accumulator as string) + converted);
                } catch (error) {
                  if (isFatalSandboxError(error) || isFatalHostError(error)) throw error;
                  delete state.conversion;
                  close(createThrowCompletion(error, budget, context.stack).value, true);
                  break;
                }
                if (!separator) {
                  state.index++;
                  state.value = state.result = undefined;
                }
                state.phase = separator ? "next-method" : "next";
                break;
              }
              case "next-method":
                state.next = await bridge.getProperty!(state.receiver, "next", context.sourceReference,
                  (state.property ??= {phase: "init"}) as import("../property-operation-state.js").PropertyOperationState);
                delete state.property;
                state.phase = "next";
                break;
              case "next":
                if (!isSandboxClosure(state.next)) throw new TypeError("Iterator next must be callable.");
                state.result = await invokeBuiltinClosure(state.next, [], budget, context, state.receiver);
                if (state.result === null || typeof state.result !== "object") throw new TypeError("Iterator result must be an object.");
                state.phase = "done";
                break;
              case "done":
                if (await bridge.getProperty!(state.result, "done", context.sourceReference,
                  (state.property ??= {phase: "init"}) as import("../property-operation-state.js").PropertyOperationState)) {
                  if (!state.initialized) throw new TypeError("Cannot reduce an empty iterator without an initial value.");
                  if (name === "toArray") return values;
                  if (name === "reduce" || name === "join") return state.accumulator;
                  if (name === "some" || name === "includes") return false;
                  if (name === "every") return true;
                  return undefined;
                }
                delete state.property;
                state.phase = "value";
                break;
              case "value":
                state.value = await bridge.getProperty!(state.result, "value", context.sourceReference,
                  (state.property ??= {phase: "init"}) as import("../property-operation-state.js").PropertyOperationState);
                delete state.property;
                state.phase = "callback";
                break;
              case "callback": {
                if (name === "join") {
                  if (state.index > 0) state.accumulator = budget.allocateString((state.accumulator as string) + (state.callback as string));
                  state.phase = "join-value";
                  break;
                }
                if (name === "toArray") {
                  budget.allocateArrayLength(values.length + 1);
                  values.push(state.value);
                  checkpoint(values, 0, true);
                } else if (name === "includes") {
                  if (state.index >= (state.accumulator === undefined ? 0 : state.accumulator as number) && (state.value === state.callback || Object.is(state.value, state.callback))) {
                    close(true);
                    break;
                  }
                } else if (!state.initialized) {
                  state.accumulator = state.value;
                  state.initialized = true;
                } else {
                  let selected: SandboxValue;
                  try {
                    selected = await invokeBuiltinClosure(state.callback as SandboxClosure,
                      name === "reduce" ? [state.accumulator, state.value, state.index] : [state.value, state.index], budget, context, undefined);
                  } catch (error) {
                    if (isFatalSandboxError(error) || isFatalHostError(error)) throw error;
                    close(createThrowCompletion(error, budget, context.stack).value, true);
                    break;
                  }
                  if (name === "reduce") state.accumulator = selected;
                  else if ((name === "some" || name === "find") && selected || name === "every" && !selected) {
                    close(name === "find" ? state.value : name === "some");
                    break;
                  }
                }
                state.value = state.result = undefined;
                state.index++;
                state.phase = "next";
                break;
              }
              case "close-method":
              case "close": {
                try {
                  if (state.phase === "close-method") {
                    state.closeMethod = await bridge.getProperty!(state.receiver, "return", context.sourceReference,
                      (state.property ??= {phase: "init"}) as import("../property-operation-state.js").PropertyOperationState);
                    delete state.property;
                    state.phase = "close";
                  }
                  if (state.closeMethod !== undefined && state.closeMethod !== null) {
                    if (!isSandboxClosure(state.closeMethod)) throw new TypeError("Iterator return must be callable.");
                    const result = await invokeBuiltinClosure(state.closeMethod, [], budget, context, state.receiver);
                    if (result === null || typeof result !== "object") throw new TypeError("Iterator return must return an object.");
                  }
                } catch (error) {
                  if (isFatalSandboxError(error) || isFatalHostError(error) || !state.throwing) throw error;
                }
                if (state.throwing) throw state.completion;
                return state.completion;
              }
            }
            delete state.visited;
          }
        } finally {release()}
      }
    });
    iteratorConsumerMethods.set(closure, name);
    Object.defineProperty(prototype,name,{writable:true,configurable:true,value:closure});
  }
  registerBuiltinIdentities(realmBudget,{"%IteratorPrototype%":prototype});
  registerIntrinsicObject(realmBudget,prototype);

}
