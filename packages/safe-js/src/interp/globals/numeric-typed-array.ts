import {reflectionMethods, type ReflectionOperation} from "../reflection-frame.js";
import type {PropertyOperationState} from "../property-operation-state.js";
import {isFatalSandboxError, resumableBudgetErrors, type Budget} from "../budget.js";
import { getFunctionRealmPrototype } from "../function-realm.js";
import {
  checkTypedArrayAllocation,
  createOwnedTypedArray,
  nativeTypedArrayView,
  typedArrayNumber,
  typedArrayStorage,
  typedArrayViewLayouts,
  isNumericTypedArray,
  isTypedArrayIndex,
  numericTypedArrayConstructors,
  type NumericTypedArray,
  type NumericTypedArrayConstructor
} from "../typed-array.js";
import { createSandboxClosure, isSandboxClosure, measureSandboxData, type SandboxCallContext, type SandboxClosure, type SandboxObject, type SandboxValue } from "../values.js";
import { accessorAdapter } from "../accessors.js";
import { typedArrayPrototypes } from "../typed-array-prototypes.js";
import { createIntrinsicObject, getBoxedPrototype, getSandboxDataProperty, getSandboxPropertyDescriptor, getSandboxPrototype, materializeFunctionProperties, registerIntrinsicFunction, registerIntrinsicObject, setSandboxPrototype } from "../object-model.js";
import { registerBuiltinIdentities, resolveIntrinsicIdentity } from "../intrinsics.js";
import { invokeBuiltinClosure } from "../builtin-call.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import { retainValues } from "../resources.js";
import { objectToPrimitive, sandboxNumber, sandboxString, type PrimitiveConversionState } from "../string-coercion.js";
import { acquireSandboxIterator, readIteratorResult, restoreSandboxIterator, type IteratorAcquisition, type IteratorSnapshot, type SandboxIterator } from "../iteration.js";
import { createDataCheckpoint } from "../data-checkpoint.js";
import { createSandboxBox } from "../boxed.js";
import { arrayBufferDetached, arrayBufferLength, arrayBufferOptions, isSandboxArrayBuffer } from "../array-buffer.js";
import { isSandboxSharedArrayBuffer, sharedArrayBufferStorage } from "../shared-array-buffer.js";
import { installUint8Hex } from "./uint8-hex.js";
import { installUint8Base64 } from "./uint8-base64.js";
import { budgetedBigInt, sandboxBigInt } from "./bigint.js";
import { float16BackingViews } from "../float16-array.js";

const constructors = new WeakMap<SandboxClosure, NumericTypedArrayConstructor>();
const callbackMethods = new Set(["reduce", "reduceRight", "forEach", "every", "some", "find", "findIndex", "findLast", "findLastIndex"]);
const speciesMethods = new Set(["map", "filter", "slice", "subarray"]);
const searchMethods = new Set(["at", "includes", "indexOf", "lastIndexOf"]);

function hasBigIntContent(Native: NumericTypedArrayConstructor): boolean {
  return Native === BigInt64Array || Native === BigUint64Array;
}

function copyTypedArrayElements(target: NumericTypedArray, source: NumericTypedArray, offset: number, budget: Budget, progress?: {index: number}): void {
  if (!float16BackingViews.has(target) && !float16BackingViews.has(source)) {
    Reflect.apply(Float32Array.prototype.set, nativeTypedArrayView(target), [nativeTypedArrayView(source), offset]);
    return;
  }
  const to = typedArrayStorage(target, true);
  const from = typedArrayStorage(source, true);
  if (hasBigIntContent(to.Native) !== hasBigIntContent(from.Native))
    throw new TypeError("Cannot mix BigInt and Number typed arrays.");
  if (to.Native === from.Native) {
    new Uint8Array(to.buffer, to.byteOffset + offset * to.elementSize, from.length * from.elementSize)
      .set(new Uint8Array(from.buffer, from.byteOffset, from.length * from.elementSize));
    return;
  }
  if (to.buffer === from.buffer) {
    checkTypedArrayAllocation(from.length, budget, from.elementSize);
    const copy = new from.Native(from.length);
    const copyStorage = typedArrayStorage(copy);
    new Uint8Array(copyStorage.buffer).set(new Uint8Array(from.buffer, from.byteOffset, from.length * from.elementSize));
    source = copy;
  }
  for (let index = progress?.index ?? 0; index < from.length; index++) {
    budget.visitNode();
    target[offset + index] = source[index];
    if (progress !== undefined) progress.index = index + 1;
  }
}

export function typedArrayElement(value: SandboxValue, Native: NumericTypedArrayConstructor, budget: Budget, context?: SandboxCallContext, progress?: PrimitiveConversionState): number | Promise<number | bigint> {
  return hasBigIntContent(Native) ? sandboxBigInt(value, budget, context, false, progress) : sandboxNumber(value, budget, context, false, progress);
}

export function createNumericTypedArrayGlobal(realmBudget: Budget, nativePrototype = false, Native: NumericTypedArrayConstructor = Float32Array): SandboxClosure {
  const constructor = createSandboxClosure({
    guest: nativePrototype,
    sandbox: true,
    name: Native.name,
    length: 3,
    properties: { BYTES_PER_ELEMENT: Native.BYTES_PER_ELEMENT },
    call: () => {
      throw new TypeError("Constructor Float32Array requires 'new'.");
    },
    construct: (args, context) => {
      const budget = context?.execution === undefined ? realmBudget : realmBudget.forExecution(context.execution.budget);
      if (!nativePrototype) return allocateTypedArray(args[0], budget, Native);
      return constructTypedArray(args, budget, Native, constructor, context);
    }
  });
  constructors.set(constructor, Native);
  if (nativePrototype) reflectionMethods.set(constructor, `${Native.name}.create` as ReflectionOperation);
  return constructor;
}

async function constructTypedArray(args: readonly SandboxValue[], budget: Budget, Native: NumericTypedArrayConstructor, constructor: SandboxClosure, context?: SandboxCallContext): Promise<NumericTypedArray> {
  const callerContext: SandboxCallContext = {
    ...context, stack: context?.stack ?? [], thisValue: undefined,
    getProperty: context?.getProperty ?? ((value, key, _source, progress) => sandboxGetProperty(value, key, value, budget, bridge, undefined, progress))
  };
  const bridge: SandboxCallContext = {
    ...callerContext,
    getProperty: async (value, key, sourceReference, progress) => {
      const result = await callerContext.getProperty!(value, key, sourceReference, progress ?? (state.property ??= {phase: "init"}));
      if (progress === undefined) delete state.property;
      return result;
    },
    invokeClosure: context?.invokeClosure ?? ((callee, values, receiver, construct, newTarget) =>
      invokeBuiltinClosure(callee, values, budget, callerContext, receiver, construct, newTarget))
  };
  const frame = context?.reflectionFrame;
  const initial = {phase: "prototype", values: [], index: 0};
  const state = (frame === undefined ? initial : frame.state ??= initial) as {
    phase: string; values: SandboxValue[]; index: number;
    prototype?: SandboxValue; result?: NumericTypedArray; current?: SandboxValue; nextResult?: SandboxValue;
    offset?: number; length?: number; iterable?: true;
    acquisition?: IteratorAcquisition; iterator?: IteratorSnapshot;
    property?: PropertyOperationState; conversion?: PrimitiveConversionState; cost?: {index: number};
    lookup?: {value?: SandboxValue; depth?: number};
  };
  const source = args[0] === null || typeof args[0] !== "object" ? typedArrayLength(args[0]) : args[0];
  const newTarget = context?.newTarget ?? constructor;
  let iterator: SandboxIterator | undefined;
  const release = retainValues(budget, () => [...args, state as unknown as SandboxValue, iterator?.retainedValue]);
  const checkData = createDataCheckpoint(budget, bridge);
  try {
    if (state.iterator !== undefined) iterator = await restoreSandboxIterator(state.iterator, budget, bridge);
    while (true) {
      switch (state.phase) {
        case "prototype": {
          const candidate = await bridge.getProperty!(newTarget, "prototype", context?.sourceReference, state.property ??= {phase: "init"});
          state.prototype = candidate !== null && typeof candidate === "object" ? candidate
            : getFunctionRealmPrototype(newTarget, Native.name, getSandboxDataProperty(constructor, "prototype", budget) as SandboxObject);
          delete state.property;
          state.phase = "initialize";
          break;
        }
        case "initialize":
          if (isSandboxArrayBuffer(source) || isSandboxSharedArrayBuffer(source)) state.phase = "offset";
          else if (isNumericTypedArray(source)) {
            state.length = typedArrayStorage(source, true).length;
            checkTypedArrayAllocation(state.length, budget, Native.BYTES_PER_ELEMENT);
            state.result = createOwnedTypedArray(Native, [state.length], budget);
            state.phase = "copy";
          } else if (source !== null && typeof source === "object") {
            state.acquisition = {};
            state.phase = "acquire";
          } else {
            state.result = allocateTypedArray(source, budget, Native);
            state.phase = "install";
          }
          break;
        case "offset": {
          const number = await sandboxNumber(args[1], budget, bridge, false, state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
          state.offset = Number.isNaN(number) ? 0 : Math.trunc(number) + 0;
          if (!Number.isSafeInteger(state.offset) || state.offset < 0 || state.offset % Native.BYTES_PER_ELEMENT !== 0)
            throw new RangeError("Invalid Float32Array buffer offset.");
          delete state.conversion;
          state.phase = "buffer-length";
          break;
        }
        case "buffer-length":
          if (args[2] !== undefined) {
            const size = await sandboxNumber(args[2], budget, bridge, false, state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
            state.length = Number.isNaN(size) ? 0 : Math.trunc(size) + 0;
            if (!Number.isSafeInteger(state.length) || state.length < 0) throw new RangeError("Invalid Float32Array view length.");
          }
          delete state.conversion;
          state.phase = "buffer";
          break;
        case "buffer": {
          const buffer = source as ArrayBufferLike;
          if (arrayBufferDetached(buffer)) throw new TypeError("Cannot construct Float32Array from a detached ArrayBuffer.");
          const bytes = arrayBufferLength(buffer);
          if (state.length === undefined) {
            if ((arrayBufferOptions(buffer) === undefined && bytes % Native.BYTES_PER_ELEMENT !== 0) || state.offset! > bytes)
              throw new RangeError("Invalid Float32Array buffer length.");
            state.length = Math.floor((bytes - state.offset!) / Native.BYTES_PER_ELEMENT);
          } else if (state.offset! + state.length * Native.BYTES_PER_ELEMENT > bytes) throw new RangeError("Invalid Float32Array view length.");
          budget.allocateArrayLength(state.length);
          state.result = createOwnedTypedArray(Native, [buffer, state.offset!, args[2] === undefined ? undefined : state.length], budget);
          if (arrayBufferOptions(buffer) !== undefined)
            typedArrayViewLayouts.set(state.result, {byteOffset: state.offset!, ...(args[2] === undefined ? {} : {length: state.length})});
          state.phase = "install";
          break;
        }
        case "copy":
          copyTypedArrayElements(state.result!, source as NumericTypedArray, 0, budget, state);
          state.phase = "install";
          break;
        case "acquire":
          iterator = await acquireSandboxIterator(source, budget, bridge, false, undefined, state.acquisition);
          delete state.acquisition;
          if (iterator === undefined) state.phase = "length";
          else {
            state.iterator = iterator.snapshot?.() ?? {kind: "unsupported"};
            state.iterable = true;
            state.phase = "step";
          }
          break;
        case "step":
          budget.visitNode();
          state.phase = "next";
          break;
        case "next": {
          const next = await iterator!.next();
          if (typeof next !== "object" || next === null) throw new TypeError("Iterator result must be an object.");
          state.nextResult = next as unknown as SandboxValue;
          state.iterator = iterator!.snapshot?.() ?? {kind: "unsupported"};
          state.phase = "done";
          break;
        }
        case "done": {
          const done = (await readIteratorResult(iterator!, state.nextResult as unknown as IteratorResult<SandboxValue>, "done", bridge.invokeClosure, undefined, state.property ??= {phase: "init"})).value;
          delete state.property;
          if (done) {
            state.length = state.values.length;
            delete state.iterator;
            delete state.nextResult;
            state.phase = "allocate";
          } else state.phase = "value";
          break;
        }
        case "value":
          state.current = (await readIteratorResult(iterator!, state.nextResult as unknown as IteratorResult<SandboxValue>, "value", bridge.invokeClosure, undefined, state.property ??= {phase: "init"})).value;
          delete state.property;
          state.phase = "append";
          break;
        case "append":
          budget.allocateArrayLength(state.values.length + 1);
          state.values.push(state.current);
          state.phase = "check";
          break;
        case "check":
          checkData(state.values, 1 + (budget.limits.dataSize === undefined ? 0 : measureSandboxData([state.current])));
          delete state.current;
          delete state.nextResult;
          state.phase = "step";
          break;
        case "length":
          state.current = await bridge.getProperty!(source, "length", context?.sourceReference, state.property ??= {phase: "init"});
          delete state.property;
          state.phase = "length-number";
          break;
        case "length-number": {
          const number = await sandboxNumber(state.current, budget, bridge, false, state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
          state.length = Number.isNaN(number) || number <= 0 ? 0 : Math.min(Math.trunc(number), Number.MAX_SAFE_INTEGER);
          delete state.conversion;
          delete state.current;
          state.phase = "allocate";
          break;
        }
        case "allocate":
          checkTypedArrayAllocation(state.length!, budget, Native.BYTES_PER_ELEMENT);
          state.result = createOwnedTypedArray(Native, [state.length!], budget);
          state.phase = "element-step";
          checkData(state.result, 0, true);
          break;
        case "element-step":
          if (state.index === state.length) state.phase = "install";
          else {budget.visitNode(); state.phase = "element";}
          break;
        case "element":
          state.current = state.iterable ? state.values[state.index]
            : await bridge.getProperty!(source, String(state.index), context?.sourceReference, state.property ??= {phase: "init"});
          delete state.property;
          state.phase = "element-number";
          break;
        case "element-number": {
          const conversion = state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined};
          if (hasBigIntContent(Native)) {
            state.current = state.current !== null && typeof state.current === "object"
              ? await objectToPrimitive(state.current, budget, bridge, new Set(), "number", false, conversion) : state.current;
            state.cost = {index: 0};
            state.phase = "element-bigint";
          } else {
            state.current = await sandboxNumber(state.current, budget, bridge, false, conversion);
            state.phase = "element-write";
          }
          delete state.conversion;
          break;
        }
        case "element-bigint":
          state.current = budgetedBigInt(state.current, budget, false, state.cost);
          delete state.cost;
          state.phase = "element-write";
          break;
        case "element-write":
          state.result![state.index] = state.current as number | bigint;
          delete state.current;
          state.index++;
          state.phase = "element-step";
          break;
        case "install":
          setSandboxPrototype(state.result!, state.prototype as object, budget, true, state.lookup ??= {});
          return state.result!;
        default: throw new TypeError("Invalid typed array construction phase.");
      }
    }
  } catch (error) {
    if (frame !== undefined && isFatalSandboxError(error) &&
        (error.budget === "dataSize" && ["initialize", "allocate", "check"].includes(state.phase) ||
         error.budget === "arrayLength" && ["initialize", "allocate", "append"].includes(state.phase))) resumableBudgetErrors.add(error);
    throw error;
  } finally { release(); }
}

function typedArrayLength(source: SandboxValue): number {
  const number = typedArrayNumber(source);
  const length = Number.isNaN(number) ? 0 : Math.trunc(number);
  if (length < 0 || !Number.isSafeInteger(length)) throw new RangeError("Invalid typed array length.");
  return length;
}

function allocateTypedArray(source: SandboxValue, budget: Budget, Native: NumericTypedArrayConstructor): NumericTypedArray {
      if (Array.isArray(source) || isNumericTypedArray(source)) {
        const length = isNumericTypedArray(source) ? typedArrayStorage(source).length : source.length;
        checkTypedArrayAllocation(length, budget, Native.BYTES_PER_ELEMENT);
        if (isNumericTypedArray(source)) {
          typedArrayStorage(source, true);
          const result = createOwnedTypedArray(Native, [length], budget);
          copyTypedArrayElements(result, source, 0, budget);
          return result;
        }
        const result = createOwnedTypedArray(Native, [length], budget);
        for (let index = 0; index < length; index += 1) {
          budget.visitNode();
          const descriptor = Object.getOwnPropertyDescriptor(source, index);
          if (descriptor !== undefined && !("value" in descriptor))
            throw new TypeError("Float32Array input accessors are not supported.");
          const value = descriptor?.value;
          result[index] = hasBigIntContent(Native) ? budgetedBigInt(value, budget) : typedArrayNumber(value);
        }
        return result;
      }
      const length = typedArrayLength(source);
      checkTypedArrayAllocation(length, budget, Native.BYTES_PER_ELEMENT);
      return createOwnedTypedArray(Native, [length], budget);
}

export function createNumericTypedArrayPrototypes(realmBudget: Budget, bindings: Record<keyof typeof numericTypedArrayConstructors, SandboxClosure>): void {
  const shared = createIntrinsicObject();
  const abstractCall = () => { throw new TypeError("Abstract TypedArray constructor cannot be called."); };
  const typedArray = createSandboxClosure({ guest: true, sandbox: true, name: "TypedArray", length: 0,
    call: abstractCall, construct: abstractCall });
  Object.defineProperty(materializeFunctionProperties(typedArray), "prototype", { value: shared, writable: false });
  Object.defineProperty(materializeFunctionProperties(typedArray), "from", {
    writable: true, configurable: true,
    value: createSandboxClosure({ guest: true, sandbox: true, name: "from", length: 1,
      call: async (args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const target = context?.thisValue;
        const [source, mapper, receiver] = args;
        if (!isSandboxClosure(target) || target.construct === undefined)
          throw new TypeError("TypedArray.from requires a constructor receiver.");
        if (mapper !== undefined && !isSandboxClosure(mapper))
          throw new TypeError("TypedArray.from mapper must be callable.");
        if (source === null || source === undefined)
          throw new TypeError("TypedArray.from requires a non-null source.");
        const callerContext: SandboxCallContext = {
          ...context, stack: context?.stack ?? [], thisValue: target,
          getProperty: context?.getProperty ?? ((value, key, _source, progress) => sandboxGetProperty(value, key, value, budget, bridge, undefined, progress))
        };
        const bridge: SandboxCallContext = {
          ...callerContext,
          getProperty: async (value, key, sourceReference, progress) => {
            const result = await callerContext.getProperty!(value, key, sourceReference, progress ?? (state.property ??= {phase: "init"}));
            if (progress === undefined) delete state.property;
            return result;
          },
          invokeClosure: callerContext.invokeClosure ?? ((callee, values, thisValue, construct, newTarget) =>
            invokeBuiltinClosure(callee, values, budget, callerContext, thisValue, construct, newTarget))
        };
        const frame = context?.reflectionFrame;
        const initial = {phase: "acquire", values: [], index: 0};
        const state = (frame === undefined ? initial : frame.state ??= initial) as {
          phase: string; values: SandboxValue[]; index: number; length?: number; iterable?: true;
          current?: SandboxValue; nextResult?: SandboxValue; result?: NumericTypedArray;
          acquisition?: IteratorAcquisition; iterator?: IteratorSnapshot;
          property?: PropertyOperationState; conversion?: PrimitiveConversionState; cost?: {index: number};
        };
        let iterator: SandboxIterator | undefined;
        const release = retainValues(budget, () => [target, state as unknown as SandboxValue, iterator?.retainedValue, ...args]);
        const checkData = createDataCheckpoint(budget, bridge);
        try {
          if (state.iterator !== undefined) iterator = await restoreSandboxIterator(state.iterator, budget, bridge);
          while (true) {
            switch (state.phase) {
              case "acquire":
                iterator = await acquireSandboxIterator(source, budget, bridge, false, undefined, state.acquisition ??= {});
                delete state.acquisition;
                if (iterator === undefined) state.phase = "length";
                else {
                  state.iterable = true;
                  state.iterator = iterator.snapshot?.() ?? {kind: "unsupported"};
                  state.phase = "step";
                }
                break;
              case "step":
                budget.visitNode();
                state.phase = "next";
                break;
              case "next": {
                const next = await iterator!.next();
                if (typeof next !== "object" || next === null) throw new TypeError("Iterator result must be an object.");
                state.nextResult = next as unknown as SandboxValue;
                state.iterator = iterator!.snapshot?.() ?? {kind: "unsupported"};
                state.phase = "done";
                break;
              }
              case "done": {
                const done = (await readIteratorResult(iterator!, state.nextResult as unknown as IteratorResult<SandboxValue>, "done", bridge.invokeClosure, undefined, state.property ??= {phase: "init"})).value;
                delete state.property;
                if (done) {
                  state.length = state.values.length;
                  delete state.iterator;
                  delete state.nextResult;
                  state.phase = "construct";
                } else state.phase = "value";
                break;
              }
              case "value":
                state.current = (await readIteratorResult(iterator!, state.nextResult as unknown as IteratorResult<SandboxValue>, "value", bridge.invokeClosure, undefined, state.property ??= {phase: "init"})).value;
                delete state.property;
                state.phase = "append";
                break;
              case "append":
                budget.allocateArrayLength(state.values.length + 1);
                state.values.push(state.current);
                state.phase = "check";
                break;
              case "check":
                checkData(state.values, 1 + (budget.limits.dataSize === undefined ? 0 : measureSandboxData([state.current])));
                delete state.current;
                delete state.nextResult;
                state.phase = "step";
                break;
              case "length":
                state.current = await bridge.getProperty!(source, "length", context?.sourceReference, state.property ??= {phase: "init"});
                delete state.property;
                state.phase = "length-number";
                break;
              case "length-number": {
                const number = await sandboxNumber(state.current, budget, bridge, false, state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
                state.length = Number.isNaN(number) || number <= 0 ? 0 : Math.min(Math.trunc(number), Number.MAX_SAFE_INTEGER);
                delete state.conversion;
                delete state.current;
                state.phase = "construct";
                break;
              }
              case "construct": {
                const result = await invokeBuiltinClosure(target, [state.length], budget, bridge, undefined, true);
                if (!isNumericTypedArray(result) || typedArrayStorage(result, true).length < state.length!)
                  throw new TypeError("TypedArray.from constructor must return sufficient typed storage.");
                state.result = result;
                state.phase = "element-step";
                checkData(result, 0, true);
                break;
              }
              case "element-step":
                if (state.index === state.length) return state.result!;
                budget.visitNode();
                state.phase = "element";
                break;
              case "element":
                state.current = state.iterable ? state.values[state.index]
                  : await bridge.getProperty!(source, String(state.index), context?.sourceReference, state.property ??= {phase: "init"});
                delete state.property;
                state.phase = "map";
                break;
              case "map":
                if (mapper !== undefined) state.current = await invokeBuiltinClosure(mapper, [state.current, state.index], budget, bridge, receiver);
                state.phase = "convert";
                break;
              case "convert": {
                const conversion = state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined};
                if (hasBigIntContent(typedArrayStorage(state.result!).Native)) {
                  state.current = state.current !== null && typeof state.current === "object"
                    ? await objectToPrimitive(state.current, budget, bridge, new Set(), "number", false, conversion) : state.current;
                  state.cost = {index: 0};
                  state.phase = "bigint";
                } else {
                  state.current = await sandboxNumber(state.current, budget, bridge, false, conversion);
                  state.phase = "write";
                }
                delete state.conversion;
                break;
              }
              case "bigint":
                state.current = budgetedBigInt(state.current, budget, false, state.cost);
                delete state.cost;
                state.phase = "write";
                break;
              case "write":
                state.result![state.index] = state.current as number | bigint;
                delete state.current;
                state.index++;
                state.phase = "element-step";
                break;
              default: throw new TypeError("Invalid typed array from phase.");
            }
          }
        } finally { release(); }
      }
    })
  });
  reflectionMethods.set(materializeFunctionProperties(typedArray).from as SandboxClosure, "TypedArray.from");
  Object.defineProperty(materializeFunctionProperties(typedArray), "of", {
    writable: true, configurable: true,
    value: createSandboxClosure({ guest: true, sandbox: true, name: "of", length: 0,
      call: async (args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const target = context?.thisValue;
        if (!isSandboxClosure(target) || target.construct === undefined)
          throw new TypeError("TypedArray.of requires a constructor receiver.");
        const callerContext: SandboxCallContext = {
          ...context, stack: context?.stack ?? [], thisValue: target,
          getProperty: context?.getProperty ?? ((value, key) => sandboxGetProperty(value, key, value, budget, context))
        };
        context = {
          ...callerContext,
          invokeClosure: callerContext.invokeClosure ?? ((callee, values, receiver, construct, newTarget) =>
            invokeBuiltinClosure(callee, values, budget, callerContext, receiver, construct, newTarget))
        };
        const frame = context?.reflectionFrame;
        const initial = {phase: "construct", index: 0};
        const state = (frame === undefined ? initial : frame.state ??= initial) as {
          phase: string; index: number; result?: NumericTypedArray; current?: SandboxValue; cost?: {index: number};
        };
        const release = retainValues(budget, () => [target, state as unknown as SandboxValue, ...args, frame?.conversion?.hook, frame?.conversion?.property]);
        try {
          if (state.phase === "construct") {
            const result = await invokeBuiltinClosure(target, [args.length], budget, context, undefined, true);
            if (!isNumericTypedArray(result) || typedArrayStorage(result, true).length < args.length)
              throw new TypeError("TypedArray.of constructor must return sufficient typed storage.");
            state.result = result;
            state.phase = "step";
          }
          while (state.index < args.length) {
            if (state.phase === "step") {
              budget.visitNode();
              state.phase = "value";
            }
            if (state.phase === "value") {
              const value = args[state.index];
              const conversion = frame === undefined ? undefined : frame.conversion ??= {phase: "exotic-get", index: 0, hook: undefined};
              if (hasBigIntContent(typedArrayStorage(state.result!).Native)) {
                state.current = value !== null && typeof value === "object"
                  ? await objectToPrimitive(value, budget, context, new Set(), "number", false, conversion) : value;
                state.cost = {index: 0};
                state.phase = "bigint";
              } else {
                state.current = await sandboxNumber(value, budget, context, false, conversion);
                state.phase = "write";
              }
              if (frame !== undefined) delete frame.conversion;
            }
            if (state.phase === "bigint") {
              state.current = budgetedBigInt(state.current, budget, false, state.cost);
              delete state.cost;
              state.phase = "write";
            }
            state.result![state.index] = state.current as number | bigint;
            delete state.current;
            state.index++;
            state.phase = "step";
          }
          return state.result!;
        } finally { release(); }
      }
    })
  });
  reflectionMethods.set(materializeFunctionProperties(typedArray).of as SandboxClosure, "TypedArray.of");
  const prototypes = new Map<NumericTypedArrayConstructor, SandboxObject>();
  for (const [name, Native] of Object.entries(numericTypedArrayConstructors)) {
    const constructor = bindings[name as keyof typeof bindings];
    const prototype = createIntrinsicObject();
    Object.defineProperties(materializeFunctionProperties(constructor), {
      prototype: { value: prototype, writable: false },
      BYTES_PER_ELEMENT: { value: Native.BYTES_PER_ELEMENT, writable: false, enumerable: false, configurable: false }
    });
    Object.defineProperties(prototype, {
      constructor: { value: constructor, writable: true, configurable: true },
      BYTES_PER_ELEMENT: { value: Native.BYTES_PER_ELEMENT }
    });
    setSandboxPrototype(constructor, typedArray);
    setSandboxPrototype(prototype, shared);
    prototypes.set(Native, prototype);
  }
  installUint8Hex(realmBudget, bindings.Uint8Array, prototypes.get(Uint8Array)!);
  installUint8Base64(realmBudget, bindings.Uint8Array, prototypes.get(Uint8Array)!);
  for (const [name, Native] of Object.entries(numericTypedArrayConstructors)) {
    registerIntrinsicFunction(realmBudget, bindings[name as keyof typeof bindings]);
    registerIntrinsicObject(realmBudget, prototypes.get(Native)!);
  }
  Object.defineProperty(shared, "constructor", { value: typedArray, writable: true, configurable: true });
  setSandboxPrototype(shared, getSandboxPrototype(Object.create(null), realmBudget));
  const getters: SandboxClosure[] = [];
  const species = createSandboxClosure({ guest: true, sandbox: true, name: "get [Symbol.species]", length: 0,
    call: (_args, context) => context?.thisValue });
  getters.push(species);
  Object.defineProperty(materializeFunctionProperties(typedArray), Symbol.species, {
    get: accessorAdapter(species, "get"), configurable: true
  });
  for (const key of ["length", "byteLength", "byteOffset", "buffer"] as const) {
    const getter = createSandboxClosure({ guest: true, sandbox: true, name: `get ${key}`, length: 0,
      call: (_args, context) => {
        if (!isNumericTypedArray(context?.thisValue)) throw new TypeError(`TypedArray ${key} requires a typed array receiver.`);
        const storage = typedArrayStorage(context.thisValue);
        return key === "byteLength" ? storage.length * storage.elementSize : storage[key];
      }
    });
    getters.push(getter);
    Object.defineProperty(shared, key, { get: accessorAdapter(getter, "get"), configurable: true });
  }
  for (const key of ["set", "slice", "subarray", "fill", "copyWithin", "reverse", "toReversed", "at", "includes", "indexOf", "lastIndexOf", "forEach", "every", "some", "find", "findIndex", "findLast", "findLastIndex", "sort", "toSorted", "with", "reduce", "reduceRight", "map", "filter", "toLocaleString"])
    Object.defineProperty(shared, key, { value: getTypedArrayMember(new Float32Array(0), key, realmBudget, bindings), writable: true, configurable: true });
  const arrayPrototype = resolveIntrinsicIdentity(realmBudget, '["Array","prototype"]') as SandboxObject;
  Object.defineProperty(shared, "toString", { value: getSandboxDataProperty(arrayPrototype, "toString", realmBudget), writable: true, configurable: true });
  const join = createSandboxClosure({ guest: true, sandbox: true, name: "join", length: 1,
    call: async (args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      if (!isNumericTypedArray(context?.thisValue)) throw new TypeError("TypedArray join requires a typed array receiver.");
      const receiver = context.thisValue;
      const frame = context.reflectionFrame?.operation === "TypedArray.join" ? context.reflectionFrame : undefined;
      const state = (frame?.state ?? {phase: "separator", length: typedArrayStorage(receiver, true).length,
        index: 0, separator: ",", text: ""}) as {
        phase: "separator" | "separator-admit" | "step" | "append";
        length: number; index: number; separator: string; text: string; conversion?: PrimitiveConversionState;
      };
      if (frame !== undefined) frame.state = state as unknown as SandboxValue;
      const release = retainValues(budget, () => [receiver, state as unknown as SandboxValue, ...args]);
      try {
        if (state.phase === "separator") {
          const value = args[0];
          if (value !== undefined) {
            const primitive = value !== null && typeof value === "object"
              ? await objectToPrimitive(value, budget, context, new Set(), "string", false,
                state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : value;
            if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
            state.separator = String(primitive);
            delete state.conversion;
          }
          state.phase = value === undefined ? "step" : "separator-admit";
        }
        if (state.phase === "separator-admit") {
          budget.allocateString(state.separator);
          state.phase = "step";
        }
        while (state.index < state.length) {
          if (state.phase === "step") {
            budget.visitNode();
            const value = receiver[state.index];
            state.text += (state.index === 0 ? "" : state.separator) + (value === undefined ? "" : String(value));
            state.phase = "append";
          }
          budget.allocateString(state.text);
          state.index++;
          state.phase = "step";
        }
        return state.text;
      } catch (error) {
        if (frame !== undefined && (state.phase === "separator-admit" || state.phase === "append") &&
            isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
        throw error;
      } finally { release(); }
    }
  });
  reflectionMethods.set(join, "TypedArray.join");
  Object.defineProperty(shared, "join", {value: join, writable: true, configurable: true});
  const tagGetter = createSandboxClosure({ guest: true, sandbox: true, name: "get [Symbol.toStringTag]", length: 0,
    call: (_args, context) => isNumericTypedArray(context?.thisValue) ? typedArrayStorage(context.thisValue).Native.name : undefined });
  getters.push(tagGetter);
  Object.defineProperty(shared, Symbol.toStringTag, { get: accessorAdapter(tagGetter, "get"), configurable: true });
  for (const key of ["values", "keys", "entries"] as const) {
    const method = getSandboxDataProperty(arrayPrototype, key, realmBudget) as SandboxClosure;
    const closure = createSandboxClosure({ guest: true, sandbox: true, name: key, length: 0,
      call: (args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        if (!isNumericTypedArray(context?.thisValue)) throw new TypeError(`TypedArray ${key} requires a typed array receiver.`);
        typedArrayStorage(context.thisValue, true);
        return invokeBuiltinClosure(method, args, budget, context, context.thisValue);
      }
    });
    Object.defineProperty(shared, key, { value: closure, writable: true, configurable: true });
    if (key === "values") Object.defineProperty(shared, Symbol.iterator, { value: closure, writable: true, configurable: true });
  }
  typedArrayPrototypes.set(realmBudget.realm, prototypes);
  registerBuiltinIdentities(realmBudget, { ...bindings, "%TypedArray%": typedArray });
  registerIntrinsicFunction(realmBudget, typedArray);
  registerIntrinsicObject(realmBudget, shared);
  for (const getter of getters) registerIntrinsicFunction(realmBudget, getter);
}

export function numericTypedArrayConstructor(value: unknown): NumericTypedArrayConstructor | undefined {
  return typeof value === "object" && value !== null ? constructors.get(value as SandboxClosure) : undefined;
}

export function getTypedArrayMember(
  value: NumericTypedArray,
  property: string | number,
  realmBudget: Budget,
  bindings?: Record<keyof typeof numericTypedArrayConstructors, SandboxClosure>
): SandboxValue {
  const key = String(property);
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor !== undefined) {
    if (!("value" in descriptor)) throw new TypeError("Float32Array accessors are not supported.");
    return descriptor.value;
  }
  if (bindings === undefined && typedArrayPrototypes.has(realmBudget.realm)) return undefined;
  const storage = typedArrayStorage(value);
  if (key === "length") return storage.length;
  if (key === "byteLength") return storage.length * storage.elementSize;
  if (key === "byteOffset") return storage.byteOffset;
  if (key === "BYTES_PER_ELEMENT") return storage.elementSize;
  if (!["set", "slice", "subarray", "fill", "copyWithin", "reverse", "toReversed", "at", "includes", "indexOf", "lastIndexOf", "forEach", "every", "some", "find", "findIndex", "findLast", "findLastIndex", "sort", "toSorted", "with", "reduce", "reduceRight", "map", "filter", "toLocaleString"].includes(key)) return undefined;
  const sorting = key === "sort" || key === "toSorted";
  const reversing = key === "reverse" || key === "toReversed";
  const replacing = key === "with" || key === "fill";
  const numberPrototype = key === "toLocaleString" ? getBoxedPrototype(0, realmBudget) : undefined;
  const bigintPrototype = key === "toLocaleString" ? getBoxedPrototype(0n, realmBudget) : undefined;
  const method = createSandboxClosure({
    guest: true,
    sandbox: true,
    name: key,
    length: key === "reverse" || key === "toReversed" || key === "toLocaleString" ? 0 : key === "sort" || key === "toSorted" || key === "reduce" || key === "reduceRight" || key === "map" || key === "filter" || key === "set" || key === "fill" || key === "at" || key === "includes" || key === "indexOf" || key === "lastIndexOf" || key === "forEach" || key === "every" || key === "some" || key === "find" || key === "findIndex" || key === "findLast" || key === "findLastIndex" ? 1 : 2,
    call: (args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      if ((key === "sort" || key === "toSorted") && args[0] !== undefined && !isSandboxClosure(args[0]))
        throw new TypeError("TypedArray sort comparator must be callable.");
      const receiver = context?.thisValue;
      if (!isNumericTypedArray(receiver))
        throw new TypeError(`Float32Array#${key} requires a Float32Array receiver.`);
      const resumingCallback = (callbackMethods.has(key) || speciesMethods.has(key) || sorting || reversing || replacing || searchMethods.has(key) || key === "toLocaleString" || key === "copyWithin") && context?.reflectionFrame?.state !== undefined;
      const storage = typedArrayStorage(receiver, !resumingCallback && (key === "sort" || key === "toSorted" || key === "with" || key === "reduce" || key === "reduceRight" || key === "map" || key === "filter" || key === "slice" || key === "fill" || key === "copyWithin" || key === "reverse" || key === "toReversed" || key === "at" || key === "includes" || key === "indexOf" || key === "lastIndexOf" || key === "forEach" || key === "every" || key === "some" || key === "find" || key === "findIndex" || key === "findLast" || key === "findLastIndex" || key === "toLocaleString"));
      const elementPrototype = hasBigIntContent(storage.Native) ? bigintPrototype : numberPrototype;
      const defaultConstructor = bindings?.[storage.Native.name as keyof typeof bindings];
      const prototypeValue = defaultConstructor === undefined ? undefined : getSandboxDataProperty(defaultConstructor, "prototype", budget);
      const resultPrototype = prototypeValue !== null && typeof prototypeValue === "object" ? prototypeValue : undefined;
      if (reversing) {
        const initial = {phase: key === "toReversed" ? "allocate" : "reverse", length: storage.length, index: 0};
        const state = (context?.reflectionFrame === undefined ? initial : context.reflectionFrame.state ??= initial) as {
          phase: string; length: number; index: number; result?: NumericTypedArray;
        };
        const release = retainValues(budget, () => [receiver, ...args, state as unknown as SandboxValue]);
        try {
          if (state.phase === "allocate") {
            checkTypedArrayAllocation(state.length, budget, storage.elementSize);
            state.result = createOwnedTypedArray(storage.Native, [state.length], budget);
            if (resultPrototype !== undefined) setSandboxPrototype(state.result, resultPrototype, budget);
            state.phase = "copy";
            createDataCheckpoint(budget, context)(state.result, 0, true);
          }
          if (state.phase === "copy") {
            while (state.index < state.length) {
              budget.visitNode();
              state.result![state.index] = receiver[state.length - state.index - 1]!;
              state.index++;
            }
            return state.result;
          }
          const bytes = new Uint8Array(storage.buffer, storage.byteOffset, state.length * storage.elementSize);
          while (state.index < Math.floor(state.length / 2)) {
            const upper = state.length - state.index - 1;
            budget.visitNode();
            for (let offset = 0; offset < storage.elementSize; offset++) {
              const saved = bytes[state.index * storage.elementSize + offset];
              bytes[state.index * storage.elementSize + offset] = bytes[upper * storage.elementSize + offset];
              bytes[upper * storage.elementSize + offset] = saved;
            }
            state.index++;
          }
          return receiver;
        } finally { release(); }
      }
      const callerContext: SandboxCallContext = {
        ...context, stack: context?.stack ?? [], thisValue: receiver,
        getProperty: context?.getProperty ?? ((value, property) => sandboxGetProperty(value, property, value, budget, bridge))
      };
      const bridge: SandboxCallContext = {
        ...callerContext,
        invokeClosure: context?.invokeClosure ?? ((callee, values, thisValue, construct, newTarget) =>
          invokeBuiltinClosure(callee, values, budget, callerContext, thisValue, construct, newTarget))
      };
      if (sorting) {
        const comparator = args[0] as SandboxClosure | undefined;
        const initial = {phase: "allocate", length: storage.length, index: 0, width: 1, start: 0, middle: 0, end: 0, left: 0, right: 0, output: 0};
        const state = (context?.reflectionFrame === undefined ? initial : context.reflectionFrame.state ??= initial) as {
          phase: string; length: number; index: number; width: number; start: number; middle: number; end: number;
          left: number; right: number; output: number; items?: NumericTypedArray; scratch?: NumericTypedArray;
          comparison?: SandboxValue; takeLeft?: boolean; conversion?: PrimitiveConversionState;
        };
        return (async () => {
          const release = retainValues(budget, () => [receiver, ...args, state as unknown as SandboxValue]);
          const checkData = createDataCheckpoint(budget, bridge);
          const input = nativeTypedArrayView(receiver);
          let items = state.items === undefined ? undefined : nativeTypedArrayView(state.items);
          let scratch = state.scratch === undefined ? undefined : nativeTypedArrayView(state.scratch);
          try {
            for (;;) {
              switch (state.phase) {
                case "allocate":
                  if (key === "sort" && state.length < 2) return receiver;
                  checkTypedArrayAllocation(state.length, budget, storage.elementSize);
                  state.items = createOwnedTypedArray(storage.Native, [state.length], budget);
                  items = nativeTypedArrayView(state.items);
                  if (key === "toSorted" && resultPrototype !== undefined) setSandboxPrototype(state.items, resultPrototype, budget);
                  state.phase = "copy";
                  checkData(state.items, 0, true);
                  break;
                case "copy":
                  if (state.index === state.length) {state.phase = "scratch";break;}
                  budget.visitNode(); items![state.index] = input[state.index]!;
                  state.index++;
                  break;
                case "scratch":
                  if (state.length < 2) return state.items;
                  checkTypedArrayAllocation(state.length, budget, storage.elementSize);
                  state.scratch = createOwnedTypedArray(storage.Native, [state.length], budget);
                  scratch = nativeTypedArrayView(state.scratch);
                  if (key === "toSorted" && resultPrototype !== undefined) setSandboxPrototype(state.scratch, resultPrototype, budget);
                  state.phase = "merge";
                  checkData(state.scratch, 0, true);
                  break;
                case "merge":
                  if (state.start >= state.length) {
                    const previous = state.items; state.items = state.scratch; state.scratch = previous;
                    items = nativeTypedArrayView(state.items!); scratch = nativeTypedArrayView(state.scratch!);
                    state.width *= 2; state.start = 0;
                  }
                  if (state.width >= state.length) {
                    if (key === "toSorted") return state.items;
                    state.index = 0; state.phase = "writeback";break;
                  }
                  state.middle = Math.min(state.start + state.width, state.length);
                  state.end = Math.min(state.start + state.width * 2, state.length);
                  state.left = state.start; state.right = state.middle; state.output = state.start;
                  state.phase = "step";
                  break;
                case "step": {
                  if (state.output === state.end) {state.start += state.width * 2;state.phase = "merge";break;}
                  budget.visitNode();
                  if (state.left < state.middle && state.right < state.end) {
                    if (comparator !== undefined) {state.phase = "compare";break;}
                    const a = items![state.left]!, b = items![state.right]!;
                    let order: number;
                    if (Number.isNaN(a)) order = Number.isNaN(b) ? 0 : 1;
                    else if (Number.isNaN(b)) order = -1;
                    else if (a === 0 && b === 0) order = Object.is(a, -0) ? Object.is(b, -0) ? 0 : -1 : Object.is(b, -0) ? 1 : 0;
                    else order = a < b ? -1 : a > b ? 1 : 0;
                    state.takeLeft = order <= 0;
                  } else state.takeLeft = state.right === state.end;
                  state.phase = "write";
                  break;
                }
                case "compare":
                  state.comparison = await invokeBuiltinClosure(comparator!, [items![state.left], items![state.right]], budget, bridge, undefined);
                  state.phase = "convert";
                  break;
                case "convert": {
                  const order = await sandboxNumber(state.comparison, budget, bridge, false,
                    state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
                  state.takeLeft = Number.isNaN(order) || order <= 0;
                  delete state.comparison; delete state.conversion; state.phase = "write";
                  break;
                }
                case "write":
                  scratch![state.output] = state.takeLeft ? items![state.left++]! : items![state.right++]!;
                  delete state.takeLeft; state.output++; state.phase = "step";
                  break;
                case "writeback":
                  if (state.index === state.length) return receiver;
                  budget.visitNode(); input[state.index] = items![state.index]!;
                  state.index++;
                  break;
                default: throw new TypeError("Invalid typed array sort phase.");
              }
            }
          } finally { release(); }
        })();
      }
      if (key === "toLocaleString") {
        const initial = {phase: "next", index: 0, length: storage.length, text: ""};
        const state = (context?.reflectionFrame === undefined ? initial : context.reflectionFrame.state ??= initial) as {
          phase: string; index: number; length: number; text: string; element?: SandboxValue;
          method?: SandboxValue; value?: SandboxValue; part?: string;
          property?: PropertyOperationState; conversion?: PrimitiveConversionState;
        };
        return (async () => {
          const release = retainValues(budget, () => [receiver, ...args, state as unknown as SandboxValue]);
          try {
            for (;;) {
              switch (state.phase) {
                case "next":
                  if (state.index === state.length) return state.text;
                  budget.visitNode();
                  state.element = receiver[state.index];
                  if (state.element === undefined) {state.part = ""; state.phase = "append";}
                  else state.phase = "get";
                  break;
                case "get":
                  state.method = context?.getProperty === undefined && elementPrototype !== undefined
                    ? await sandboxGetProperty(elementPrototype, "toLocaleString", state.element, budget, bridge, undefined, state.property ??= {phase: "init"})
                    : await bridge.getProperty!(state.element, "toLocaleString", undefined, state.property ??= {phase: "init"});
                  delete state.property;
                  if (!isSandboxClosure(state.method)) throw new TypeError("Element toLocaleString must be callable.");
                  state.phase = "call";
                  break;
                case "call":
                  state.value = await invokeBuiltinClosure(state.method as SandboxClosure, [args[0], args[1]], budget, bridge, state.element);
                  delete state.method;
                  state.phase = "convert";
                  break;
                case "convert":
                  if (state.value !== null && typeof state.value === "object")
                    state.value = await objectToPrimitive(state.value, budget, bridge, new Set(), "string", false, state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
                  delete state.conversion; state.phase = "string";
                  break;
                case "string":
                  state.part = await sandboxString(state.value, budget, bridge);
                  delete state.value; state.phase = "append";
                  break;
                case "append":
                  state.text = budget.allocateString(state.text + (state.index === 0 ? "" : ",") + state.part);
                  delete state.element; delete state.part;
                  state.index++; state.phase = "next";
                  break;
                default: throw new TypeError("Invalid typed array locale phase.");
              }
            }
          } catch (error) {
            if (["string", "append"].includes(state.phase) && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
            throw error;
          } finally { release(); }
        })();
      }
      if (callbackMethods.has(key)) {
        const callback = args[0];
        if (!isSandboxClosure(callback)) throw new TypeError(`Float32Array#${key} callback must be callable.`);
        const reducing = key === "reduce" || key === "reduceRight";
        const backwards = key === "reduceRight" || key === "findLast" || key === "findLastIndex";
        const initial = {phase: "init", index: 0, length: storage.length};
        const state = (context?.reflectionFrame === undefined ? initial : context.reflectionFrame.state ??= initial) as {
          phase: string; index: number; length: number; accumulator?: SandboxValue; element?: SandboxValue; result?: SandboxValue;
        };
        return (async () => {
          const release = retainValues(budget, () => [receiver, ...args, state as unknown as SandboxValue]);
          try {
            for (;;) {
              switch (state.phase) {
                case "init": {
                  const hasInitialValue = args.length > 1;
                  if (reducing && !hasInitialValue && state.length === 0) throw new TypeError("Reduce of empty typed array with no initial value.");
                  state.index = backwards ? state.length - 1 : 0;
                  if (reducing) {
                    state.accumulator = hasInitialValue ? args[1] : receiver[state.index];
                    if (!hasInitialValue) state.index += backwards ? -1 : 1;
                  }
                  state.phase = "next";
                  break;
                }
                case "next":
                  if (backwards ? state.index < 0 : state.index >= state.length)
                    return reducing ? state.accumulator : key === "findIndex" || key === "findLastIndex" ? -1
                      : key === "forEach" || key === "find" || key === "findLast" ? undefined : key === "every";
                  budget.visitNode();
                  state.element = receiver[state.index];
                  state.phase = "call";
                  break;
                case "call":
                  state.result = await invokeBuiltinClosure(callback, reducing
                    ? [state.accumulator, state.element, state.index, receiver] : [state.element, state.index, receiver],
                    budget, bridge, reducing ? undefined : args[1]);
                  state.phase = "result";
                  break;
                case "result":
                  if (reducing) state.accumulator = state.result;
                  else if (key === "every" && !state.result) return false;
                  else if (key === "some" && state.result) return true;
                  else if ((key === "find" || key === "findLast") && state.result) return state.element;
                  else if ((key === "findIndex" || key === "findLastIndex") && state.result) return state.index;
                  delete state.result; delete state.element;
                  state.index += backwards ? -1 : 1;
                  state.phase = "next";
                  break;
                default: throw new TypeError("Invalid typed array callback phase.");
              }
            }
          } finally {release();}
        })();
      }
      if (searchMethods.has(key)) {
        const initial = {phase: "convert", length: storage.length, index: 0};
        const state = (context?.reflectionFrame === undefined ? initial : context.reflectionFrame.state ??= initial) as {
          phase: string; length: number; index: number; conversion?: PrimitiveConversionState;
        };
        const notFound = key === "includes" ? false : -1;
        if (key !== "at" && state.length === 0) return notFound;
        return (async () => {
          const release = retainValues(budget, () => [receiver, ...args, state as unknown as SandboxValue]);
          try {
            const backwards = key === "lastIndexOf";
            if (state.phase === "convert") {
              const numeric = backwards && args.length < 2 ? state.length - 1
                : await sandboxNumber(args[key === "at" ? 0 : 1], budget, bridge, false,
                  state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
              delete state.conversion;
              const integer = Number.isNaN(numeric) ? 0 : Math.trunc(numeric) + 0;
              const index = integer < 0 ? state.length + integer : integer;
              if (key === "at") return index < 0 || index >= state.length ? undefined : receiver[index];
              state.index = backwards ? Math.max(-1, Math.min(index, state.length - 1)) : Math.max(0, Math.min(index, state.length));
              state.phase = "scan";
            }
            while (backwards ? state.index >= 0 : state.index < state.length) {
              budget.visitNode();
              if (key === "includes" || state.index in receiver) {
                const element = receiver[state.index];
                if (element === args[0] || (key === "includes" && Number.isNaN(element) && Number.isNaN(args[0])))
                  return key === "includes" ? true : state.index + 0;
              }
              state.index += backwards ? -1 : 1;
            }
            return notFound;
          } finally { release(); }
        })();
      }
      if (replacing) {
        const initial = {phase: key === "with" ? "replacement-index" : "value", length: storage.length, index: 0};
        const state = (context?.reflectionFrame === undefined ? initial : context.reflectionFrame.state ??= initial) as {
          phase: string; length: number; index: number; replacementIndex?: number; end?: number;
          value?: number | bigint; input?: SandboxValue; cost?: {index: number};
          conversion?: PrimitiveConversionState; result?: NumericTypedArray;
        };
        return (async () => {
          const release = retainValues(budget, () => [receiver, ...args, state as unknown as SandboxValue]);
          try {
            for (;;) {
              switch (state.phase) {
                case "replacement-index": {
                  const number = await sandboxNumber(args[0], budget, bridge, false, state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
                  const relative = Number.isNaN(number) ? 0 : Math.trunc(number) + 0;
                  state.replacementIndex = relative < 0 ? state.length + relative : relative;
                  delete state.conversion; state.phase = "value";
                  break;
                }
                case "value": {
                  const value = args[key === "with" ? 1 : 0];
                  const conversion = state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined};
                  if (hasBigIntContent(storage.Native)) {
                    state.input = value !== null && typeof value === "object"
                      ? await objectToPrimitive(value, budget, bridge, new Set(), "number", false, conversion) : value;
                    state.cost = {index: 0}; state.phase = "bigint";
                  } else {
                    state.value = await sandboxNumber(value, budget, bridge, false, conversion);
                    state.phase = key === "with" ? "check" : "start";
                  }
                  delete state.conversion;
                  break;
                }
                case "bigint":
                  state.value = budgetedBigInt(state.input, budget, false, state.cost);
                  delete state.input; delete state.cost;
                  state.phase = key === "with" ? "check" : "start";
                  break;
                case "start":
                  state.index = relativeIndex(await sandboxNumber(args[1], budget, bridge, false, state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}), state.length);
                  delete state.conversion; state.phase = "end";
                  break;
                case "end":
                  state.end = args[2] === undefined ? state.length : relativeIndex(await sandboxNumber(args[2], budget, bridge, false, state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}), state.length);
                  delete state.conversion; state.phase = "check";
                  break;
                case "check":
                  if (key === "with") {
                    if (state.replacementIndex! < 0 || state.replacementIndex! >= typedArrayStorage(receiver).length)
                      throw new RangeError("Float32Array#with index is out of bounds.");
                    state.phase = "allocate";
                  } else {
                    state.end = Math.min(state.end!, typedArrayStorage(receiver, true).length);
                    state.phase = "fill";
                  }
                  break;
                case "allocate":
                  checkTypedArrayAllocation(state.length, budget, storage.elementSize);
                  state.result = createOwnedTypedArray(storage.Native, [state.length], budget);
                  if (resultPrototype !== undefined) setSandboxPrototype(state.result, resultPrototype, budget);
                  state.phase = "copy";
                  createDataCheckpoint(budget, bridge)(state.result, 0, true);
                  break;
                case "fill":
                  if (state.index >= state.end!) return receiver;
                  budget.visitNode(); receiver[state.index] = state.value!; state.index++;
                  break;
                case "copy":
                  if (state.index === state.length) return state.result;
                  budget.visitNode();
                  state.result![state.index] = state.index === state.replacementIndex ? state.value! : receiver[state.index]!;
                  state.index++;
                  break;
                default: throw new TypeError("Invalid typed array replacement phase.");
              }
            }
          } finally { release(); }
        })();
      }
      if (key === "copyWithin") {
        const initial = {phase: "target", length: storage.length};
        const state = (context?.reflectionFrame === undefined ? initial : context.reflectionFrame.state ??= initial) as {
          phase: string; length: number; target?: number; start?: number; end?: number;
          from?: number; to?: number; remaining?: number; direction?: number; conversion?: PrimitiveConversionState;
        };
        return (async () => {
          const release = retainValues(budget, () => [receiver, ...args, state as unknown as SandboxValue]);
          try {
            for (;;) {
              switch (state.phase) {
                case "target":
                  state.target = relativeIndex(await sandboxNumber(args[0], budget, bridge, false, state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}), state.length);
                  delete state.conversion; state.phase = "start";
                  break;
                case "start":
                  state.start = relativeIndex(await sandboxNumber(args[1], budget, bridge, false, state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}), state.length);
                  delete state.conversion; state.phase = "end";
                  break;
                case "end":
                  state.end = args[2] === undefined ? state.length : relativeIndex(await sandboxNumber(args[2], budget, bridge, false, state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}), state.length);
                  delete state.conversion; state.phase = "check";
                  break;
                case "check": {
                  let count = Math.min(state.end! - state.start!, state.length - state.target!);
                  if (count <= 0) return receiver;
                  const current = typedArrayStorage(receiver, true);
                  count = Math.min(count, current.length - state.start!, current.length - state.target!);
                  if (count <= 0) return receiver;
                  state.direction = state.start! < state.target! && state.target! < state.start! + count ? -1 : 1;
                  state.remaining = count * storage.elementSize;
                  state.from = current.byteOffset + state.start! * storage.elementSize + (state.direction < 0 ? state.remaining - 1 : 0);
                  state.to = current.byteOffset + state.target! * storage.elementSize + (state.direction < 0 ? state.remaining - 1 : 0);
                  state.phase = "copy";
                  break;
                }
                case "copy": {
                  const bytes = new Uint8Array(storage.buffer);
                  while (state.remaining! > 0) {
                    budget.visitNode(); bytes[state.to!] = bytes[state.from!];
                    state.from! += state.direction!; state.to! += state.direction!; state.remaining!--;
                  }
                  return receiver;
                }
                default: throw new TypeError("Invalid typed array copyWithin phase.");
              }
            }
          } finally { release(); }
        })();
      }
      if (key === "set") {
        const initial = {phase: "offset", index: 0};
        const state = (context?.reflectionFrame === undefined ? initial : context.reflectionFrame.state ??= initial) as {
          phase: string; index: number; offset?: number; targetLength?: number; length?: number;
          source?: SandboxValue; current?: SandboxValue; copy?: NumericTypedArray;
          property?: PropertyOperationState; conversion?: PrimitiveConversionState; cost?: {index: number};
        };
        return (async () => {
          const release = retainValues(budget, () => [receiver, ...args, state as unknown as SandboxValue]);
          try {
            for (;;) {
              switch (state.phase) {
                case "offset": {
                  const number = await sandboxNumber(args[1], budget, bridge, false, state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
                  state.offset = Number.isNaN(number) ? 0 : Math.trunc(number) + 0;
                  if (state.offset < 0) throw new RangeError("TypedArray#set offset is out of bounds.");
                  delete state.conversion; state.phase = "source";
                  break;
                }
                case "source":
                  state.targetLength = typedArrayStorage(receiver, true).length;
                  if (args[0] === null || args[0] === undefined) throw new TypeError("TypedArray#set requires a non-null source.");
                  state.source = typeof args[0] === "object" ? args[0] : createSandboxBox(args[0]);
                  if (isNumericTypedArray(state.source)) {
                    state.length = typedArrayStorage(state.source, true).length;
                    state.phase = "bounds";
                  } else state.phase = "length";
                  break;
                case "length":
                  state.current = await bridge.getProperty!(state.source, "length", undefined, state.property ??= {phase: "init"});
                  delete state.property; state.phase = "length-number";
                  break;
                case "length-number": {
                  const size = await sandboxNumber(state.current, budget, bridge, false, state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
                  state.length = Number.isNaN(size) || size <= 0 ? 0 : Math.min(Math.trunc(size), Number.MAX_SAFE_INTEGER);
                  delete state.current; delete state.conversion; state.phase = "bounds";
                  break;
                }
                case "bounds": {
                  if (state.offset! + state.length! > state.targetLength!) throw new RangeError("TypedArray#set source is out of bounds.");
                  if (!isNumericTypedArray(state.source)) {state.phase = "step"; break;}
                  const from = typedArrayStorage(state.source);
                  if (hasBigIntContent(from.Native) !== hasBigIntContent(storage.Native)) throw new TypeError("Cannot mix BigInt and Number typed arrays.");
                  const shared = isSandboxSharedArrayBuffer(storage.buffer) && isSandboxSharedArrayBuffer(from.buffer) &&
                    sharedArrayBufferStorage(storage.buffer).block === sharedArrayBufferStorage(from.buffer).block;
                  state.phase = storage.buffer === from.buffer || shared ? "allocate" : "typed-copy";
                  break;
                }
                case "allocate": {
                  const from = typedArrayStorage(state.source as NumericTypedArray);
                  checkTypedArrayAllocation(state.length!, budget, from.elementSize);
                  state.copy = createOwnedTypedArray(from.Native, [state.length!], budget);
                  state.phase = "clone";
                  createDataCheckpoint(budget, bridge)(state.copy, 0, true);
                  break;
                }
                case "clone": {
                  const from = typedArrayStorage(state.source as NumericTypedArray), to = typedArrayStorage(state.copy!);
                  const input = new Uint8Array(from.buffer), output = new Uint8Array(to.buffer);
                  while (state.index < state.length!) {
                    budget.visitNode();
                    for (let byte = 0; byte < from.elementSize; byte++) output[state.index * from.elementSize + byte] = input[from.byteOffset + state.index * from.elementSize + byte];
                    state.index++;
                  }
                  state.index = 0; state.phase = "typed-copy";
                  break;
                }
                case "typed-copy": {
                  const source = state.copy ?? state.source as NumericTypedArray;
                  const from = typedArrayStorage(source), to = typedArrayStorage(receiver);
                  const input = new Uint8Array(from.buffer), output = new Uint8Array(to.buffer);
                  while (state.index < state.length!) {
                    budget.visitNode();
                    if (from.Native === to.Native) {
                      for (let byte = 0; byte < from.elementSize; byte++)
                        output[to.byteOffset + (state.offset! + state.index) * to.elementSize + byte] = input[from.byteOffset + state.index * from.elementSize + byte];
                    } else receiver[state.offset! + state.index] = source[state.index];
                    state.index++;
                  }
                  return undefined;
                }
                case "step":
                  if (state.index === state.length) return undefined;
                  budget.visitNode(); state.phase = "get";
                  break;
                case "get":
                  state.current = await bridge.getProperty!(state.source, String(state.index), undefined, state.property ??= {phase: "init"});
                  delete state.property; state.phase = "convert";
                  break;
                case "convert": {
                  const conversion = state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined};
                  if (hasBigIntContent(storage.Native)) {
                    if (state.current !== null && typeof state.current === "object") state.current = await objectToPrimitive(state.current, budget, bridge, new Set(), "number", false, conversion);
                    state.cost = {index: 0}; state.phase = "bigint";
                  } else {
                    state.current = await sandboxNumber(state.current, budget, bridge, false, conversion);
                    state.phase = "write";
                  }
                  delete state.conversion;
                  break;
                }
                case "bigint":
                  state.current = budgetedBigInt(state.current, budget, false, state.cost);
                  delete state.cost; state.phase = "write";
                  break;
                case "write":
                  receiver[state.offset! + state.index] = state.current as number | bigint;
                  delete state.current; state.index++; state.phase = "step";
                  break;
                default: throw new TypeError("Invalid typed array set phase.");
              }
            }
          } finally { release(); }
        })();
      }
      const callback = key === "map" || key === "filter" ? args[0] : undefined;
      if ((key === "map" || key === "filter") && !isSandboxClosure(callback)) throw new TypeError(`Float32Array#${key} callback must be callable.`);
      const initial = {phase: "start", size: storage.length, start: 0, length: storage.length, index: 0, offset: storage.byteOffset, tracking: false, kept: []};
      const state = (context?.reflectionFrame === undefined ? initial : context.reflectionFrame.state ??= initial) as {
        phase: string; size: number; start: number; length: number; index: number; offset: number; tracking: boolean;
        kept: Array<number | bigint | undefined>; candidate?: SandboxValue; result?: NumericTypedArray;
        element?: number | bigint; mapped?: SandboxValue; number?: number | bigint;
        count?: number; bytes?: boolean; cost?: {index: number}; property?: PropertyOperationState; conversion?: PrimitiveConversionState;
      };
      return (async () => {
        const release = retainValues(budget, () => [receiver, ...args, state as unknown as SandboxValue]);
        const checkData = createDataCheckpoint(budget, bridge);
        try {
          for (;;) {
            switch (state.phase) {
              case "start":
                if (key === "slice" || key === "subarray") state.start = relativeIndex(await sandboxNumber(args[0], budget, bridge, false,
                  state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}), state.size);
                delete state.conversion;
                state.phase = "end";
                break;
              case "end": {
                const end = key === "map" || key === "filter" || args[1] === undefined ? state.size
                  : relativeIndex(await sandboxNumber(args[1], budget, bridge, false,
                    state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}), state.size);
                delete state.conversion;
                state.length = Math.max(end - state.start, 0);
                const layout = typedArrayViewLayouts.get(receiver);
                state.offset = (layout?.byteOffset ?? state.offset) + state.start * storage.elementSize;
                state.tracking = layout !== undefined && layout.length === undefined && args[1] === undefined;
                state.phase = key === "filter" ? "select" : "constructor";
                break;
              }
              case "select":
                if (state.index === state.size) {
                  state.length = state.kept.length; state.index = 0; state.phase = "constructor"; break;
                }
                budget.visitNode();
                state.element = receiver[state.index]; state.phase = "select-call";
                break;
              case "select-call":
                state.mapped = await invokeBuiltinClosure(callback as SandboxClosure, [state.element, state.index, receiver], budget, bridge, args[1]);
                state.phase = "selected";
                break;
              case "selected":
                if (state.mapped) {
                  budget.allocateArrayLength(state.kept.length + 1);
                  state.kept.push(state.element);
                  state.phase = "selected-data";
                  checkData(state.kept, 1 + (budget.limits.dataSize === undefined ? 0 : measureSandboxData([state.element])));
                } else state.phase = "selected-data";
                break;
              case "selected-data":
                delete state.element; delete state.mapped;
                state.index++; state.phase = "select";
                break;
              case "constructor":
                if (defaultConstructor !== undefined) state.candidate = await bridge.getProperty!(receiver, "constructor", context?.sourceReference, state.property ??= {phase: "init"});
                delete state.property; state.phase = "species";
                break;
              case "species":
                if (state.candidate !== undefined) {
                  if (state.candidate === null || typeof state.candidate !== "object") throw new TypeError("TypedArray constructor must be an object.");
                  state.candidate = await bridge.getProperty!(state.candidate, Symbol.species, context?.sourceReference, state.property ??= {phase: "init"});
                }
                delete state.property; state.phase = "construct";
                break;
              case "construct":
                if (state.candidate !== undefined && state.candidate !== null && state.candidate !== defaultConstructor) {
                  if (!isSandboxClosure(state.candidate) || state.candidate.construct === undefined) throw new TypeError("TypedArray species must be a constructor.");
                  const values: SandboxValue[] = key !== "subarray" ? [state.length]
                    : state.tracking ? [storage.buffer, state.offset] : [storage.buffer, state.offset, state.length];
                  const result = await invokeBuiltinClosure(state.candidate, values, budget, bridge, undefined, true);
                  if (!isNumericTypedArray(result)) throw new TypeError("TypedArray species must return typed storage.");
                  const target = typedArrayStorage(result, true);
                  if (hasBigIntContent(target.Native) !== hasBigIntContent(storage.Native)) throw new TypeError("TypedArray species must preserve content type.");
                  if (key !== "subarray" && target.length < state.length) throw new TypeError("TypedArray species returned insufficient storage.");
                  state.result = result;
                }
                state.phase = "allocate";
                break;
              case "allocate":
                if (state.result === undefined) {
                  if (key === "subarray") {
                    state.result = createOwnedTypedArray(storage.Native, [storage.buffer, state.offset, state.tracking ? undefined : state.length], budget);
                    if (arrayBufferOptions(storage.buffer) !== undefined) typedArrayViewLayouts.set(state.result, {byteOffset: state.offset, ...(state.tracking ? {} : {length: state.length})});
                  } else {
                    checkTypedArrayAllocation(state.length, budget, storage.elementSize);
                    state.result = createOwnedTypedArray(storage.Native, [state.length], budget);
                  }
                  if (resultPrototype !== undefined) setSandboxPrototype(state.result, resultPrototype, budget);
                }
                if (key === "subarray") return state.result;
                state.phase = key === "map" ? "map" : key === "filter" ? "filter-copy" : "slice";
                break;
              case "map":
                if (state.index === state.length) return state.result;
                budget.visitNode(); state.element = receiver[state.index]; state.phase = "map-call";
                break;
              case "map-call":
                state.mapped = await invokeBuiltinClosure(callback as SandboxClosure, [state.element, state.index, receiver], budget, bridge, args[1]);
                state.phase = "map-convert";
                break;
              case "map-convert": {
                const conversion = state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined};
                if (hasBigIntContent(typedArrayStorage(state.result!).Native)) {
                  state.mapped = state.mapped !== null && typeof state.mapped === "object"
                    ? await objectToPrimitive(state.mapped, budget, bridge, new Set(), "number", false, conversion) : state.mapped;
                  state.cost = {index: 0}; state.phase = "map-bigint";
                } else {
                  state.number = await sandboxNumber(state.mapped, budget, bridge, false, conversion);
                  state.phase = "map-store";
                }
                delete state.conversion;
                break;
              }
              case "map-bigint":
                state.number = budgetedBigInt(state.mapped, budget, false, state.cost);
                delete state.cost; state.phase = "map-store";
                break;
              case "map-store":
                state.result![state.index] = state.number!;
                delete state.element; delete state.mapped; delete state.number;
                state.index++; state.phase = "map";
                break;
              case "filter-copy":
                if (state.index === state.length) return state.result;
                budget.visitNode(); state.result![state.index] = state.kept[state.index] ?? NaN;
                state.index++;
                break;
              case "slice": {
                if (state.length === 0) return state.result;
                const current = typedArrayStorage(receiver, true), target = typedArrayStorage(state.result!, true);
                state.count = Math.min(state.length, Math.max(current.length - state.start, 0));
                state.bytes = current.Native === target.Native;
                if (state.bytes) state.count *= storage.elementSize;
                state.phase = "slice-copy";
                break;
              }
              case "slice-copy": {
                if (state.index === state.count) return state.result;
                budget.visitNode();
                if (state.bytes) {
                  const current = typedArrayStorage(receiver), target = typedArrayStorage(state.result!);
                  const sourceBytes = new Uint8Array(current.buffer), targetBytes = new Uint8Array(target.buffer);
                  targetBytes[target.byteOffset + state.index] = sourceBytes[state.offset + state.index]!;
                } else state.result![state.index] = receiver[state.start + state.index]!;
                state.index++;
                break;
              }
              default: throw new TypeError("Invalid typed array species phase.");
            }
          }
        } finally { release(); }
      })();
    }
  });
  if (callbackMethods.has(key) || speciesMethods.has(key) || sorting || reversing || replacing || searchMethods.has(key) || key === "toLocaleString" || key === "copyWithin" || key === "set") reflectionMethods.set(method, `TypedArray.${key}` as ReflectionOperation);
  return method;
}

export function setTypedArrayMember(
  value: NumericTypedArray,
  property: PropertyKey,
  entry: SandboxValue,
  budget: Budget,
  context?: SandboxCallContext,
  progress?: PrimitiveConversionState
): void | Promise<void> {
  const key = typeof property === "symbol" ? property : String(property);
  if (typeof key !== "symbol" && isTypedArrayIndex(key)) {
    return (async () => {
      const release = retainValues(budget, () => [value, entry]);
      try {
        const number = await typedArrayElement(entry, typedArrayStorage(value).Native, budget, context, progress);
        Reflect.set(value, key, number);
      } finally { release(); }
    })();
  }
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  const inherited = descriptor ?? getSandboxPropertyDescriptor(value, key, budget);
  if (
    descriptor === undefined && typeof key === "string" &&
    !typedArrayPrototypes.has(budget.realm) &&
    ["length", "byteLength", "byteOffset", "buffer", "BYTES_PER_ELEMENT"].includes(key)
  )
    throw new TypeError(`Cannot assign to read only property '${String(key)}'.`);
  if (inherited !== undefined && (!("value" in inherited) || !inherited.writable))
    throw new TypeError(`Cannot assign to read only property '${String(key)}'.`);
  Object.defineProperty(
    value,
    key,
    descriptor === undefined
      ? { value: entry, configurable: true, enumerable: true, writable: true }
      : { value: entry }
  );
}

function relativeIndex(numeric: number, length: number): number {
  const integer = Number.isNaN(numeric) ? 0 : Math.trunc(numeric) + 0;
  return integer < 0 ? Math.max(length + integer, 0) : Math.min(integer, length);
}
