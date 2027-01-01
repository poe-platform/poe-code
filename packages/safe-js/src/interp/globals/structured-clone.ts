import {isFatalSandboxError, resumableBudgetErrors, type Budget} from "../budget.js";
import { arrayBufferDetached, arrayBufferLength, arrayBufferOptions, isSandboxArrayBuffer } from "../array-buffer.js";
import { readPropertyDescriptor } from "../accessors.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import { acquireSandboxIterator, readIteratorResult, restoreSandboxIterator, type IteratorAcquisition, type IteratorSnapshot, type SandboxIterator } from "../iteration.js";
import { isSandboxCollectionIterator } from "../collection-iterator.js";
import { isSandboxRegExpIterator } from "../regexp-iterator.js";
import { assertSandboxGraphDepth } from "../../graph-depth.js";
import { CompileScope } from "../regex/compile-guard.js";
import { retainValues } from "../resources.js";
import { createDataCheckpoint } from "../data-checkpoint.js";
import { objectToPrimitive, sandboxString, type PrimitiveConversionState } from "../string-coercion.js";
import { reflectionMethods } from "../reflection-frame.js";
import { invokeBuiltinClosure } from "../builtin-call.js";
import type { PropertyOperationState } from "../property-operation-state.js";
import {
  allocateProducedSandboxValue, cloneStructuredGraph, createSandboxClosure,
  isSandboxClosure, isSandboxMap, isSandboxPromise, isSandboxSet, reconcileCompiledValues,
  type SandboxCallContext, type SandboxClosure, type SandboxValue, type StructuredCloneProgress
} from "../values.js";

const transferBuffer = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "transfer")?.value;
const resizeBuffer = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "resize")?.value;

export function createStructuredCloneGlobal(realmBudget: Budget): SandboxClosure {
  const method = createSandboxClosure({
    guest: true, sandbox: true, name: "structuredClone", length: 1,
    call: (args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      if (args.length === 0) throw new TypeError("structuredClone requires a value argument.");
      const [value, options] = args;
      if (options !== undefined && options !== null && typeof options !== "object")
        throw new TypeError("structuredClone options must be an object.");
      return cloneStructuredValue(value, options, budget, context);
    }
  });
  reflectionMethods.set(method, "structuredClone");
  return method;
}

async function cloneStructuredValue(value: SandboxValue, options: SandboxValue, budget: Budget, context?: SandboxCallContext): Promise<SandboxValue> {
  const initial = {phase: "options", index: 0, size: 0, items: [], transfers: [], graph: {frames: [], copies: [], buffers: []}};
  const state = (context?.reflectionFrame === undefined ? initial : context.reflectionFrame.state ??= initial) as {
    phase: string; index: number; size: number; items: SandboxValue[]; transfers: ArrayBuffer[];
    value?: SandboxValue; entry?: SandboxValue; result?: SandboxValue; stringValue?: SandboxValue; graph: StructuredCloneProgress;
    iterator?: IteratorSnapshot; acquisition?: IteratorAcquisition; property?: PropertyOperationState; conversion?: PrimitiveConversionState;
  };
  const caller: SandboxCallContext = {
    ...context, stack: context?.stack ?? [], thisValue: context?.thisValue,
    getProperty: context?.getProperty ?? ((object, key, _source, progress) => sandboxGetProperty(object, key, object, budget, bridge, undefined, progress))
  };
  const bridge: SandboxCallContext = {
    ...caller,
    getProperty: async (object, key, source, progress) => {
      const result = await caller.getProperty!(object, key, source, progress ?? (state.property ??= {phase: "init"}));
      if (progress === undefined) delete state.property;
      return result;
    },
    invokeClosure: caller.invokeClosure ?? ((callee, args, receiver, construct, newTarget) =>
      invokeBuiltinClosure(callee, args, budget, caller, receiver, construct, newTarget))
  };
  const parent = context?.compilation;
  const operation = budget.acquireCompileOwner(false, parent?.owner);
  const compilation = parent?.owner === operation.owner ? parent : new CompileScope(operation.owner);
  let iterator: SandboxIterator | undefined;
  const release = retainValues(budget, () => [value, options, state as unknown as SandboxValue, iterator?.retainedValue]);
  try {
    if (state.iterator !== undefined) iterator = await restoreSandboxIterator(state.iterator, budget, bridge);
    for (;;) {
      switch (state.phase) {
        case "options":
          state.value = options === undefined || options === null ? undefined : await bridge.getProperty!(options, "transfer");
          state.phase = state.value === undefined ? "validate" : "acquire";
          break;
        case "acquire":
          if (state.value === null || typeof state.value !== "object") throw new TypeError("Transfer list must be an iterable object.");
          iterator = await acquireSandboxIterator(state.value, budget, bridge, false, undefined, state.acquisition ??= {});
          if (iterator === undefined) throw new TypeError("Transfer list must be iterable.");
          state.iterator = iterator.snapshot?.() ?? {kind: "unsupported"};
          delete state.acquisition;
          state.phase = "step";
          break;
        case "step":
          budget.visitNode();
          state.phase = "next";
          break;
        case "next":
          state.entry = await iterator!.next() as unknown as SandboxValue;
          state.iterator = iterator!.snapshot?.() ?? {kind: "unsupported"};
          state.phase = "done";
          break;
        case "done": {
          const done = (await readIteratorResult(iterator!, state.entry as unknown as IteratorResult<SandboxValue>, "done", bridge.invokeClosure, undefined, state.property ??= {phase: "init"})).value;
          delete state.property;
          if (done) {delete state.iterator; delete state.entry; state.phase = "validate";}
          else state.phase = "value";
          break;
        }
        case "value":
          state.value = (await readIteratorResult(iterator!, state.entry as unknown as IteratorResult<SandboxValue>, "value", bridge.invokeClosure, undefined, state.property ??= {phase: "init"})).value;
          delete state.property; delete state.entry;
          state.phase = "append";
          break;
        case "append":
          if (state.value === null || typeof state.value !== "object") throw new TypeError("Transfer list elements must be objects.");
          budget.allocateArrayLength(state.items.length + 1);
          budget.provisionDataUsage(state.items.length + 2)();
          state.items.push(state.value);
          state.phase = "step";
          break;
        case "validate": {
          const seen = new Set(state.transfers);
          while (state.index < state.items.length) {
            budget.visitNode();
            const item = state.items[state.index];
            if (!isSandboxArrayBuffer(item) || seen.has(item)) throw new DOMException("Invalid or duplicate transferable.", "DataCloneError");
            seen.add(item); state.transfers.push(item); state.index++;
          }
          state.index = 0; state.phase = "prepare";
          break;
        }
        case "prepare":
          while (state.index < state.transfers.length) {
            const buffer = state.transfers[state.index], length = arrayBufferLength(buffer);
            budget.allocateArrayLength(arrayBufferOptions(buffer)?.maxByteLength ?? length);
            state.size += length + 1; state.index++;
          }
          state.phase = "reserve";
          break;
        case "reserve":
          budget.provisionDataUsage(state.size)();
          for (const buffer of state.transfers)
            state.graph.buffers.push([buffer, Reflect.construct(ArrayBuffer, [arrayBufferLength(buffer), arrayBufferOptions(buffer)]) as ArrayBuffer]);
          state.phase = "clone";
          break;
        case "clone": {
          const copyState = {seen: new WeakMap(state.graph.copies), float32Buffers: new WeakMap(state.graph.buffers), compilation, resetRegexLastIndex: true, structuredClone: true};
          const walker = cloneStructuredGraph(value, copyState, budget, 0, state.graph);
          try {
            let step = walker.next();
            while (!step.done) {
              const request = step.value;
              if ("stringValue" in request) {
                createDataCheckpoint(budget, bridge)(request.stringValue, 0, true);
                if (!Object.hasOwn(state, "stringValue")) {
                  state.stringValue = request.stringValue !== null && typeof request.stringValue === "object"
                    ? await objectToPrimitive(request.stringValue, budget, bridge, new Set(), "string", false,
                      state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : request.stringValue;
                  delete state.conversion;
                }
                const text = await sandboxString(state.stringValue, budget, bridge);
                delete state.stringValue;
                step = walker.next(text);
              } else {
                createDataCheckpoint(budget, bridge)(request.receiver, 0, true);
                step = walker.next(await readPropertyDescriptor(request.descriptor, request.receiver, bridge));
              }
            }
            state.result = step.value;
          } finally {walker.return(undefined);}
          state.index = 0; state.size = 0; state.phase = "bytes";
          break;
        }
        case "bytes":
          while (state.index < state.transfers.length) {
            const buffer = state.transfers[state.index];
            if (!arrayBufferDetached(buffer)) {
              const length = arrayBufferLength(buffer);
              budget.allocateArrayLength(arrayBufferOptions(buffer)?.maxByteLength ?? length);
              const destination = state.graph.buffers[state.index][1];
              budget.provisionDataUsage(Math.max(0, length - arrayBufferLength(destination)))();
              if (arrayBufferLength(destination) !== length) Reflect.apply(resizeBuffer, destination, [length]);
              new Uint8Array(destination).set(new Uint8Array(buffer));
              state.size += length + 1;
            }
            state.index++;
          }
          state.phase = "admit";
          break;
        case "admit":
          assertSandboxGraphDepth(state.result);
          assertStructuredCloneable(state.result, new WeakSet());
          allocateProducedSandboxValue(state.result, budget);
          if (compilation !== parent) reconcileCompiledValues(budget, [state.result], compilation);
          state.phase = "checkpoint";
          break;
        case "checkpoint":
          if (state.transfers.length > 0) createDataCheckpoint(budget, bridge)(state.result, 0, true);
          state.index = 0; state.phase = "charge";
          break;
        case "charge":
          if (state.transfers.length > 0) {
            while (state.index < state.size + state.transfers.length) {
              const cost = Math.min(state.size + state.transfers.length - state.index, Math.max(1, (budget.limits.maxSteps ?? Infinity) - budget.stepsUsed));
              budget.visitNode(cost); state.index += cost;
            }
            budget.provisionDataUsage(transferBuffer === undefined ? state.size : state.transfers.length)();
            for (const buffer of state.transfers) {
              if (arrayBufferDetached(buffer)) throw new DOMException("Cannot transfer a detached ArrayBuffer.", "DataCloneError");
              if (transferBuffer !== undefined) Reflect.apply(transferBuffer, buffer, [0]);
              else structuredClone(buffer, {transfer: [buffer]});
              if (!arrayBufferDetached(buffer)) throw new DOMException("ArrayBuffer cannot be transferred.", "DataCloneError");
            }
          }
          return state.result;
        default: throw new TypeError("Invalid structured clone continuation.");
      }
    }
  } catch (error) {
    if (context?.reflectionFrame !== undefined && isFatalSandboxError(error)) resumableBudgetErrors.add(error);
    throw error;
  } finally {
    release();
    if (compilation !== parent) compilation.dispose();
    operation.release();
  }
}

function assertStructuredCloneable(value: SandboxValue, seen: WeakSet<object>): void {
  if (typeof value === "symbol") throw new DOMException("Cannot clone a symbol value.", "DataCloneError");
  if (isSandboxClosure(value) || isSandboxPromise(value) || isSandboxCollectionIterator(value) || isSandboxRegExpIterator(value))
    throw new DOMException("Cannot clone closures, promises, or collection iterators.", "DataCloneError");
  if (typeof value !== "object" || value === null || seen.has(value)) return;
  seen.add(value);
  if (isSandboxMap(value)) {
    for (const [key, entry] of value.entries) {
      assertStructuredCloneable(key, seen);
      assertStructuredCloneable(entry, seen);
    }
    return;
  }
  if (isSandboxSet(value)) {
    for (const entry of value.values) assertStructuredCloneable(entry, seen);
    return;
  }
  for (const entry of Object.values(value)) assertStructuredCloneable(entry, seen);
}
