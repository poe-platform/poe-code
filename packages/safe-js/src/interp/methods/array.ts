import {reflectionPaths} from "../reflection-frame.js";
import type {PropertyOperationState} from "../property-operation-state.js";
import type {PrimitiveConversionState} from "../string-coercion.js";
import { createTrackedProxy } from "../../platform/types.js";
import { Budget } from "../budget.js";
import { createSandboxBox } from "../boxed.js";
import {
  createSandboxClosure,
  defineOwnDataProperty,
  isSandboxClosure,
  isSandboxMap,
  isSandboxPromise,
  isSandboxSet,
  measureSandboxData,
  type SandboxArray,
  type SandboxCallContext,
  type SandboxClosure,
  type SandboxObject,
  type SandboxValue
} from "../values.js";
import { assertCollectionMutable, enterRunningState } from "../running-state.js";
import { retainValues } from "../resources.js";
import { getSandboxDataProperty, getSandboxPrototype, setSandboxPrototype } from "../object-model.js";
import { arrayJoin, sandboxNumber, sandboxString } from "../string-coercion.js";
import { invokeBuiltinClosure } from "../builtin-call.js";
import { defineDataProperty, objectProperties } from "../globals/object-array.js";
import { setSandboxProperty } from "../interpreter.js";
import { readPropertyDescriptor } from "../accessors.js";
import { getSandboxPropertyDescriptor } from "../object-model.js";
import { sandboxIsArray } from "../guest-proxy-array.js";
import { guestProxyStates } from "../guest-proxy.js";
import { isNumericTypedArray } from "../typed-array.js";
import { getFunctionRealmPrototype } from "../function-realm.js";
import { getIntrinsicIdentity } from "../intrinsics.js";

type ArraySpeciesState = {
  phase: "constructor" | "species" | "construct"; array?: boolean; candidate?: SandboxValue; property: PropertyOperationState;
};

async function arraySpeciesCreate(value: ArrayLikeValue, length: number, options: ArrayMethodOptions,
  state: ArraySpeciesState = {phase: "constructor", property: {phase: "init"}}): Promise<SandboxValue & object> {
  const receiver = arrayLikeSources.get(value) ?? value;
  const read = (target: SandboxValue, key: PropertyKey) => options.context?.getProperty !== undefined
    ? options.context.getProperty(target, key, options.context.sourceReference, state.property)
    : readPropertyDescriptor(getSandboxPropertyDescriptor(target, key, options.budget) ?? { value: undefined }, target, options.context);
  state.array ??= sandboxIsArray(receiver, options.budget);
  if (state.array) {
    if (state.phase === "constructor") {
      state.candidate = await read(receiver, "constructor");
      if (isSandboxClosure(state.candidate) && state.candidate.construct !== undefined) {
        const prototype = getFunctionRealmPrototype(state.candidate, "Array", undefined);
        if (prototype !== getSandboxPrototype([], options.budget) && getIntrinsicIdentity(state.candidate) === '["Array"]')
          state.candidate = undefined;
      }
      state.property = {phase: "init"};
      state.phase = "species";
    }
    if (state.phase === "species") {
      if (typeof state.candidate === "object" && state.candidate !== null) {
        state.candidate = await read(state.candidate, Symbol.species);
        if (state.candidate === null) state.candidate = undefined;
      }
      state.property = {phase: "init"};
      state.phase = "construct";
    }
    if (state.candidate !== undefined) {
      if (!isSandboxClosure(state.candidate) || state.candidate.construct === undefined)
        throw new TypeError("Array species must be a constructor.");
      return await invokeBuiltinClosure(state.candidate, [length], options.budget, options.context, undefined, true) as SandboxValue & object;
    }
  }
  return createDefaultArray(length, options.budget);
}

async function defineArrayResult(result: SandboxValue & object, index: number, value: SandboxValue, options: ArrayMethodOptions, progress?: PropertyOperationState): Promise<void> {
  if (index >= Number.MAX_SAFE_INTEGER) throw new TypeError("Array result exceeds the safe integer limit.");
  if (Array.isArray(result)) options.budget.allocateArrayLength(index + 1);
  if (guestProxyStates.has(result) || isNumericTypedArray(result)) {
    await defineDataProperty(result, String(index), {
      value, writable: true, enumerable: true, configurable: true
    }, options.budget, options.context, true, progress);
  } else {
    defineOwnDataProperty(objectProperties(result, true), String(index), value);
  }
}

type ArrayLikeValue =
  | SandboxArray
  | (SandboxObject & { [index: number]: SandboxValue; length: number });
const arrayLikeSources = new WeakMap<object, SandboxValue & object>();
const activeArrayCallbacks = new WeakMap<object, { depth: number; leave: () => void }>();
const localeArrays = new WeakSet<object>();

export type ArrayMethodName =
  | "map"
  | "filter"
  | "find"
  | "findIndex"
  | "findLast"
  | "findLastIndex"
  | "some"
  | "every"
  | "reduce"
  | "reduceRight"
  | "forEach"
  | "flatMap"
  | "flat"
  | "includes"
  | "indexOf"
  | "lastIndexOf"
  | "join"
  | "toLocaleString"
  | "slice"
  | "concat"
  | "splice"
  | "fill"
  | "copyWithin"
  | "at"
  | "sort"
  | "reverse"
  | "toSorted"
  | "toReversed"
  | "toSpliced"
  | "with"
  | "push"
  | "pop"
  | "shift"
  | "unshift";

export type ArrayMethodOptions = {
  budget: Budget;
  context?: SandboxCallContext;
  hasProperty?: (value: SandboxValue, property: string, progress?: PropertyOperationState) => boolean | Promise<boolean>;
  setProperty?: (
    value: SandboxValue,
    property: string,
    entry: SandboxValue,
    progress?: PropertyOperationState
  ) => void | Promise<void>;
  deleteProperty?: (value: SandboxValue, property: string | number, progress?: PropertyOperationState) => boolean | Promise<boolean>;
  callClosure: (
    closure: SandboxClosure,
    args: readonly SandboxValue[],
    stack: readonly string[],
    thisValue?: SandboxValue
  ) => Promise<SandboxValue>;
};

export const arrayMethodLengths: Record<ArrayMethodName, number> = {
  map: 1, filter: 1, find: 1, findIndex: 1, findLast: 1, findLastIndex: 1,
  some: 1, every: 1, reduce: 1, reduceRight: 1, forEach: 1, flatMap: 1,
  flat: 0, includes: 1, indexOf: 1, lastIndexOf: 1, join: 1, toLocaleString: 0,
  slice: 2, concat: 1, splice: 2, fill: 1, copyWithin: 2, at: 1, sort: 1,
  reverse: 0, toSorted: 1, toReversed: 0, toSpliced: 2, with: 2,
  push: 1, pop: 0, shift: 0, unshift: 1
};

export const arrayMethodNames = new Set(Object.keys(arrayMethodLengths) as ArrayMethodName[]);

export function getArrayMember(
  value: ArrayLikeValue,
  property: string | number,
  options: ArrayMethodOptions
): SandboxValue | undefined {
  const index = getArrayIndex(property);
  if (index !== undefined) {
    return Object.hasOwn(value, index) ? value[index] : undefined;
  }

  if (property === "length") {
    return value.length;
  }

  if (Object.hasOwn(value, property)) {
    return (value as unknown as Record<string, SandboxValue>)[String(property)];
  }

  if (isArrayMethodName(property)) {
    return createSandboxClosure({
      sandbox: true,
      name: `Array#${property}`,
      call: (args, context) =>
        callArrayMethod(
          context?.thisValue,
          property,
          args,
          { ...options, context },
          context?.stack ?? []
        )
    });
  }

  return undefined;
}

function getArrayIndex(property: string | number): number | undefined {
  const index = typeof property === "number" ? property : Number(property);
  if (
    !Number.isSafeInteger(index) ||
    index < 0 ||
    index >= 2 ** 32 - 1 ||
    String(index) !== String(property)
  ) {
    return undefined;
  }

  return index;
}

export function isArrayMethodName(property: string | number): property is ArrayMethodName {
  return typeof property === "string" && arrayMethodNames.has(property as ArrayMethodName);
}

export async function callArrayMethod(
  receiver: SandboxValue,
  methodName: ArrayMethodName,
  args: readonly SandboxValue[],
  options: ArrayMethodOptions,
  stack: readonly string[] = []
): Promise<SandboxValue> {
  if (methodName === "join") return arrayJoin(receiver, args[0], options.budget, options.context);
  if (methodName === "includes" || methodName === "indexOf" || methodName === "lastIndexOf" || methodName === "at")
    return lookupArray(receiver, methodName, args, options);
  if (methodName === "slice") return sliceArray(receiver, args, options);
  if (methodName === "splice") return spliceArray(receiver, args, options);
  if (methodName === "flat") return flattenArray(receiver, args, options);
  if (methodName === "concat") return concatArray(receiver, args, options);
  if (methodName === "toReversed" || methodName === "toSpliced" || methodName === "with")
    return copyArray(receiver, methodName, args, options);
  if (methodName === "fill" || methodName === "copyWithin") return writeArrayRange(receiver, methodName, args, options);
  if (methodName === "reverse") return reverseArray(receiver, options);
  if (methodName === "push" || methodName === "pop" || methodName === "shift" || methodName === "unshift")
    return changeArrayEnds(receiver, methodName, args, options);
  if ((methodName === "sort" || methodName === "toSorted") && args[0] !== undefined) {
    getRequiredCallback(methodName, args[0]);
  }
  const iterating = Object.hasOwn(reflectionPaths, `Array.${methodName}`);
  const frame = iterating && options.context?.reflectionFrame?.operation === `Array.${methodName}` ? options.context.reflectionFrame : undefined;
  const sorting = methodName === "sort" || methodName === "toSorted";
  const state: ArrayCallbackState | ArraySortState | undefined = !iterating ? undefined
    : frame?.state as unknown as ArrayCallbackState | ArraySortState | undefined ?? {
      receiver, phase: "init", property: {phase: "init"}, length: 0, index: 0,
      ...(sorting ? {values: [], undefinedCount: 0, cursor: 0} : {targetIndex: 0})
    };
  if (state !== undefined) {
    if (frame !== undefined) frame.state = state as unknown as SandboxValue;
    receiver = state.receiver;
  }
  if (receiver === null || receiver === undefined)
    throw new TypeError("Array method requires a receiver.");
  if (typeof receiver !== "object") {
    receiver = createSandboxBox(receiver);
    options.budget.chargeDataUsage(measureSandboxData([receiver]));
  }
  if (state?.phase === "init") { state.receiver = receiver; state.phase = "length"; }
  const retainedReceiver = {};
  options.budget.setRetainedValues(retainedReceiver, () => [receiver]);
  try {
    const value =
      state !== undefined || Array.isArray(receiver)
        ? (receiver as ArrayLikeValue)
        : await arrayLikeView(receiver, options);
    if (isMutatingArrayMethod(methodName)) {
      assertCollectionMutable(receiver);
    }

    if (isCallbackArrayMethod(methodName)) {
      let callbackState = activeArrayCallbacks.get(receiver);
      if (callbackState === undefined) {
        callbackState = { depth: 0, leave: enterRunningState(receiver) };
        activeArrayCallbacks.set(receiver, callbackState);
      }
      callbackState.depth += 1;
      try {
        const result = state === undefined ? await callArrayMethodUnlocked(value, methodName, args, options)
          : sorting ? await sortArray(state as ArraySortState, methodName, args[0] as SandboxClosure | undefined, options, stack)
          : await iterateArrayCallback(state as ArrayCallbackState, methodName, args, options, stack);
        return result === value ? receiver : result;
      } finally {
        callbackState.depth -= 1;
        if (callbackState.depth === 0) {
          activeArrayCallbacks.delete(receiver);
          callbackState.leave();
        }
      }
    }

    const result = sorting ? await sortArray(state as ArraySortState, methodName, args[0] as SandboxClosure | undefined, options, stack)
      : await callArrayMethodUnlocked(value, methodName, args, options);
    return result === value ? receiver : result;
  } finally {
    options.budget.setRetainedValues(retainedReceiver, undefined);
  }
}

async function arrayLikeView(
  receiver: SandboxValue & object,
  options: ArrayMethodOptions
): Promise<ArrayLikeValue> {
  const rawLength =
    options.context?.getProperty !== undefined
      ? await options.context.getProperty(receiver, "length")
      : getSandboxDataProperty(receiver, "length", options.budget);
  const number = await sandboxNumber(rawLength, options.budget, options.context);
  const length =
    Number.isNaN(number) || number <= 0 ? 0 : Math.min(Math.trunc(number), Number.MAX_SAFE_INTEGER);
  // The view is internal only: callbacks, results, and accounting keep the guest receiver.
  const view = createTrackedProxy(
    Object.create(null) as SandboxObject & { [index: number]: SandboxValue; length: number },
    {
      get: (_target, key) => {
        // This implementation-only view is not a guest thenable.
        if (key === "then") return undefined;
        options.budget.visitNode();
        if (key === "length") return length;
        if (typeof key !== "string") return undefined;
        return options.context?.getProperty !== undefined
          ? options.context.getProperty(receiver, key)
          : getSandboxDataProperty(receiver, key, options.budget);
      },
      has: (_target, key) => {
        options.budget.visitNode();
        for (
          let current: object | null = receiver;
          current !== null;
          current = getSandboxPrototype(current, options.budget)
        ) {
          options.budget.visitNode();
          if (Object.hasOwn(current, key)) return true;
        }
        return false;
      },
    }
  );
  arrayLikeSources.set(view, receiver);
  return view;
}

async function callArrayMethodUnlocked(
  value: ArrayLikeValue,
  methodName: ArrayMethodName,
  args: readonly SandboxValue[],
  options: ArrayMethodOptions
): Promise<SandboxValue> {
  switch (methodName) {
    case "toLocaleString": {
      const receiver = arrayLikeSources.get(value) ?? value;
      const length = value.length;
      if (localeArrays.has(receiver)) return "";
      localeArrays.add(receiver);
      let text = "";
      const release = retainValues(options.budget, () => [receiver, text, ...args]);
      try {
        for (let index = 0; index < length; index++) {
          options.budget.visitNode();
          const element = options.context?.getProperty === undefined
            ? getSandboxDataProperty(receiver, String(index), options.budget)
            : await options.context.getProperty(receiver, String(index));
          let part = "";
          if (element !== null && element !== undefined) {
            const method = options.context?.getProperty === undefined
              ? getSandboxDataProperty(element, "toLocaleString", options.budget)
              : await options.context.getProperty(element, "toLocaleString");
            if (!isSandboxClosure(method)) throw new TypeError("Element toLocaleString must be callable.");
            const converted = await invokeBuiltinClosure(method, [args[0], args[1]], options.budget, options.context, element);
            part = await sandboxString(converted, options.budget, options.context);
          }
          text = options.budget.allocateString(text + (index === 0 ? "" : ",") + part);
        }
        return text;
      } finally {
        release();
        localeArrays.delete(receiver);
      }
    }

  }
}

function isCallbackArrayMethod(methodName: ArrayMethodName): boolean {
  return (
    methodName === "map" ||
    methodName === "filter" ||
    methodName === "find" ||
    methodName === "findIndex" ||
    methodName === "findLast" ||
    methodName === "findLastIndex" ||
    methodName === "some" ||
    methodName === "every" ||
    methodName === "reduce" ||
    methodName === "reduceRight" ||
    methodName === "forEach" ||
    methodName === "flatMap" ||
    methodName === "sort"
  );
}

function isMutatingArrayMethod(methodName: ArrayMethodName): boolean {
  return (
    methodName === "splice" ||
    methodName === "sort" ||
    methodName === "push" ||
    methodName === "pop" ||
    methodName === "shift" ||
    methodName === "unshift"
  );
}

function getRequiredCallback(
  methodName: ArrayMethodName,
  value: SandboxValue | undefined
): SandboxClosure {
  if (!isSandboxClosure(value)) {
    throw new TypeError(`Array#${methodName} requires a sandbox closure callback.`);
  }

  return value;
}

function hasArrayElement(value: ArrayLikeValue, index: number, options: ArrayMethodOptions, progress?: PropertyOperationState): boolean | Promise<boolean> {
  const receiver = arrayLikeSources.get(value) ?? value;
  return options.hasProperty === undefined ? index in value : options.hasProperty(receiver, String(index), progress);
}

function writeArrayProperty(
  value: ArrayLikeValue,
  key: string | number,
  entry: SandboxValue,
  options: ArrayMethodOptions,
  progress?: PropertyOperationState
): void | Promise<void> {
  options.budget.visitNode();
  const receiver = arrayLikeSources.get(value) ?? value;
  if (Array.isArray(receiver)) {
    if (key === "length") options.budget.allocateArrayLength(Number(entry));
    else if (typeof key === "number") options.budget.allocateArrayLength(key + 1);
  }
  if (options.setProperty !== undefined) return options.setProperty(receiver, String(key), entry, progress);
  if (!Reflect.set(receiver, key, entry))
    throw new TypeError(`Cannot assign to read only property '${key}'.`);
}

async function deleteArrayElement(
  value: ArrayLikeValue,
  index: number,
  options: ArrayMethodOptions,
  progress?: PropertyOperationState
): Promise<void> {
  options.budget.visitNode();
  const receiver = arrayLikeSources.get(value) ?? value;
  const deleted =
    options.deleteProperty === undefined
      ? Reflect.deleteProperty(receiver, String(index))
      : await options.deleteProperty(receiver, String(index), progress);
  if (!deleted) throw new TypeError(`Cannot delete property '${index}'.`);
}

type ArraySpliceState = {
  receiver: SandboxValue; phase: "init" | "length" | "length-number" | "start" | "delete-count" | "species" | "copy-loop" | "copy-has" | "copy-get" | "copy-define" | "copy-next" | "result-length" | "move" | "has" | "get" | "set" | "delete" | "tail" | "insert" | "final-length";
  property: PropertyOperationState; conversion?: PrimitiveConversionState; species?: ArraySpeciesState;
  raw?: SandboxValue; current?: SandboxValue; result?: SandboxValue & object;
  length: number; first: number; deleted: number; nextLength: number;
  index: number; from: number; to: number; count: number; argument: number;
};

async function spliceArray(receiver: SandboxValue, args: readonly SandboxValue[], options: ArrayMethodOptions): Promise<SandboxValue> {
  const frame = options.context?.reflectionFrame?.operation === "Array.splice" ? options.context.reflectionFrame : undefined;
  const state: ArraySpliceState = frame?.state as unknown as ArraySpliceState | undefined
    ?? {receiver, phase: "init", property: {phase: "init"}, length: 0, first: 0, deleted: 0, nextLength: 0, index: 0, from: 0, to: 0, count: 0, argument: 0};
  if (frame !== undefined) frame.state = state as unknown as SandboxValue;
  const inserted = Math.max(args.length - 2, 0);
  const read = (key: PropertyKey) => options.context?.getProperty === undefined
    ? getSandboxDataProperty(state.receiver, key, options.budget)
    : options.context.getProperty(state.receiver, key, options.context.sourceReference, state.property);
  const release = retainValues(options.budget, () => [state.receiver, state.raw, state.current, state.result,
    state.conversion?.hook, state.species?.candidate, ...args]);
  try {
    if (state.phase === "init") {
      if (state.receiver === null || state.receiver === undefined) throw new TypeError("Array method requires a receiver.");
      if (typeof state.receiver !== "object") {
        state.receiver = createSandboxBox(state.receiver);
        options.budget.chargeDataUsage(measureSandboxData([state.receiver]));
      }
      state.phase = "length";
    }
    if (state.phase === "length") {
      state.raw = await read("length"); state.property = {phase: "init"}; state.phase = "length-number";
    }
    if (state.phase === "length-number") {
      const length = await sandboxNumber(state.raw, options.budget, options.context, false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
      state.length = Number.isNaN(length) || length <= 0 ? 0 : Math.min(Math.trunc(length), Number.MAX_SAFE_INTEGER);
      assertCollectionMutable(state.receiver as object);
      delete state.raw; delete state.conversion; state.phase = "start";
    }
    if (state.phase === "start") {
      const start = toIntegerOrInfinity(await sandboxNumber(args[0], options.budget, options.context, false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}));
      state.first = start < 0 ? Math.max(state.length + start, 0) : Math.min(start, state.length);
      delete state.conversion; state.phase = "delete-count";
    }
    if (state.phase === "delete-count") {
      state.deleted = args.length === 0 ? 0 : args.length === 1 ? state.length - state.first
        : Math.min(Math.max(toIntegerOrInfinity(await sandboxNumber(args[1], options.budget, options.context, false,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined})), 0), state.length - state.first);
      state.nextLength = state.length - state.deleted + inserted;
      if (state.nextLength > Number.MAX_SAFE_INTEGER) throw new TypeError("Array-like length exceeds the safe integer limit.");
      delete state.conversion; state.phase = "species";
    }
    if (state.phase === "species") {
      state.result = await arraySpeciesCreate(state.receiver as ArrayLikeValue, state.deleted, options,
        state.species ??= {phase: "constructor", property: {phase: "init"}});
      delete state.species; state.phase = "copy-loop";
    }
    while (state.phase === "copy-loop" || state.phase === "copy-has" || state.phase === "copy-get" || state.phase === "copy-define" || state.phase === "copy-next") {
      if (state.phase === "copy-loop") {
        if (state.index >= state.deleted) {state.phase = "result-length"; break;}
        options.budget.visitNode(); state.phase = "copy-has";
      }
      if (state.phase === "copy-has") {
        const exists = await hasArrayElement(state.receiver as ArrayLikeValue, state.first + state.index, options, state.property);
        state.property = {phase: "init"}; state.phase = exists ? "copy-get" : "copy-next";
      }
      if (state.phase === "copy-get") {
        state.current = await read(state.first + state.index); state.property = {phase: "init"}; state.phase = "copy-define";
      }
      if (state.phase === "copy-define") {
        await defineArrayResult(state.result!, state.index, state.current, options, state.property);
        state.property = {phase: "init"}; state.phase = "copy-next";
      }
      delete state.current; state.index++; state.phase = "copy-loop";
    }
    if (state.phase === "result-length") {
      await setSandboxProperty(state.result!, "length", state.deleted, options.budget, true, options.context, true, state.property);
      state.property = {phase: "init"};
      state.from = inserted < state.deleted ? state.first + state.deleted : state.length - 1;
      state.to = state.from - state.deleted + inserted;
      state.count = inserted === state.deleted ? 0 : state.length - state.first - state.deleted;
      state.index = state.length - 1; state.phase = "move";
    }
    while (state.phase === "move" || state.phase === "has" || state.phase === "get" || state.phase === "set" || state.phase === "delete") {
      if (state.phase === "move") {
        if (state.count === 0) {state.phase = "tail"; break;}
        options.budget.visitNode(); state.phase = "has";
      }
      if (state.phase === "has") {
        const exists = await hasArrayElement(state.receiver as ArrayLikeValue, state.from, options, state.property);
        state.property = {phase: "init"}; state.phase = exists ? "get" : "delete";
      }
      if (state.phase === "get") {
        state.current = await read(state.from); state.property = {phase: "init"}; state.phase = "set";
      }
      if (state.phase === "set")
        await writeArrayProperty(state.receiver as ArrayLikeValue, state.to, state.current, options, state.property);
      else if (state.phase === "delete")
        await deleteArrayElement(state.receiver as ArrayLikeValue, state.to, options, state.property);
      state.property = {phase: "init"}; delete state.current;
      state.from += inserted < state.deleted ? 1 : -1; state.to += inserted < state.deleted ? 1 : -1;
      state.count--; state.phase = "move";
    }
    if (state.phase === "tail") {
      while (state.index >= state.nextLength) {
        await deleteArrayElement(state.receiver as ArrayLikeValue, state.index, options, state.property);
        state.property = {phase: "init"}; state.index--;
      }
      state.phase = "insert";
    }
    if (state.phase === "insert") {
      while (state.argument < inserted) {
        await writeArrayProperty(state.receiver as ArrayLikeValue, state.first + state.argument, args[state.argument + 2], options, state.property);
        state.property = {phase: "init"}; state.argument++;
      }
      state.phase = "final-length";
    }
    await writeArrayProperty(state.receiver as ArrayLikeValue, "length", state.nextLength, options, state.property);
    budgetProducedValue(state.result, options.budget);
    budgetProducedValue(state.receiver, options.budget);
    return state.result;
  } finally { release(); }
}

type ArrayEndState = {
  receiver: SandboxValue; phase: "init" | "length" | "length-number" | "result" | "move" | "has" | "get" | "set" | "delete" | "insert" | "remove" | "final-length";
  property: PropertyOperationState; conversion?: PrimitiveConversionState;
  raw?: SandboxValue; current?: SandboxValue; result?: SandboxValue;
  length: number; nextLength: number; index: number; argument: number;
};

async function changeArrayEnds(receiver: SandboxValue, method: "push" | "pop" | "shift" | "unshift",
  args: readonly SandboxValue[], options: ArrayMethodOptions): Promise<SandboxValue> {
  const frame = options.context?.reflectionFrame?.operation === `Array.${method}` ? options.context.reflectionFrame : undefined;
  const state: ArrayEndState = frame?.state as unknown as ArrayEndState | undefined
    ?? {receiver, phase: "init", property: {phase: "init"}, length: 0, nextLength: 0, index: 0, argument: 0};
  if (frame !== undefined) frame.state = state as unknown as SandboxValue;
  const adding = method === "push" || method === "unshift";
  const read = (key: PropertyKey) => options.context?.getProperty === undefined
    ? getSandboxDataProperty(state.receiver, key, options.budget)
    : options.context.getProperty(state.receiver, key, options.context.sourceReference, state.property);
  const release = retainValues(options.budget, () => [state.receiver, state.raw, state.current, state.result, state.conversion?.hook, ...args]);
  try {
    if (state.phase === "init") {
      if (state.receiver === null || state.receiver === undefined) throw new TypeError("Array method requires a receiver.");
      if (typeof state.receiver !== "object") {
        state.receiver = createSandboxBox(state.receiver);
        options.budget.chargeDataUsage(measureSandboxData([state.receiver]));
      }
      state.phase = "length";
    }
    if (state.phase === "length") {
      const pending = read("length");
      state.raw = pending instanceof Promise ? await pending : pending;
      state.property = {phase: "init"}; state.phase = "length-number";
    }
    if (state.phase === "length-number") {
      const pending = sandboxNumber(state.raw, options.budget, options.context, false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
      const length = pending instanceof Promise ? await pending : pending;
      state.length = Number.isNaN(length) || length <= 0 ? 0 : Math.min(Math.trunc(length), Number.MAX_SAFE_INTEGER);
      assertCollectionMutable(state.receiver as object);
      state.nextLength = adding ? state.length + args.length : Math.max(state.length - 1, 0);
      if (state.nextLength > Number.MAX_SAFE_INTEGER) throw new TypeError("Array-like length exceeds the safe integer limit.");
      state.index = method === "shift" ? 1 : args.length === 0 ? -1 : state.length - 1;
      delete state.raw; delete state.conversion;
      state.phase = method === "push" ? "insert" : method === "unshift" ? "move" : state.length === 0 ? "final-length" : "result";
    }
    if (state.phase === "result") {
      state.result = await read(method === "pop" ? state.length - 1 : 0);
      state.property = {phase: "init"}; state.phase = method === "pop" ? "remove" : "move";
    }
    while (state.phase === "move" || state.phase === "has" || state.phase === "get" || state.phase === "set" || state.phase === "delete") {
      if (state.phase === "move") {
        if (method === "shift" ? state.index >= state.length : state.index < 0) {
          state.phase = method === "shift" ? "remove" : "insert";
          break;
        }
        options.budget.visitNode(); state.phase = "has";
      }
      if (state.phase === "has") {
        const exists = await hasArrayElement(state.receiver as ArrayLikeValue, state.index, options, state.property);
        state.property = {phase: "init"}; state.phase = exists ? "get" : "delete";
      }
      if (state.phase === "get") {
        state.current = await read(state.index); state.property = {phase: "init"}; state.phase = "set";
      }
      const target = method === "shift" ? state.index - 1 : state.index + args.length;
      if (state.phase === "set")
        await writeArrayProperty(state.receiver as ArrayLikeValue, target, state.current, options, state.property);
      else if (state.phase === "delete")
        await deleteArrayElement(state.receiver as ArrayLikeValue, target, options, state.property);
      state.property = {phase: "init"}; delete state.current;
      state.index += method === "shift" ? 1 : -1; state.phase = "move";
    }
    if (state.phase === "insert") {
      while (state.argument < args.length) {
        const target = method === "push" ? state.length + state.argument : state.argument;
        const pending = writeArrayProperty(state.receiver as ArrayLikeValue, target, args[state.argument], options, state.property);
        if (pending !== undefined) await pending;
        state.property = {phase: "init"}; state.argument++;
      }
      state.phase = "final-length";
    }
    if (state.phase === "remove") {
      await deleteArrayElement(state.receiver as ArrayLikeValue, state.length - 1, options, state.property);
      state.property = {phase: "init"}; state.phase = "final-length";
    }
    await writeArrayProperty(state.receiver as ArrayLikeValue, "length", state.nextLength, options, state.property);
    if (adding) { budgetProducedValue(state.receiver, options.budget); return state.nextLength; }
    return budgetProducedValue(state.result, options.budget);
  } finally { release(); }
}

type ArrayReverseState = {
  receiver: SandboxValue; phase: "init" | "length" | "length-number" | "loop" | "lower-has" | "lower-get" | "upper-has" | "upper-get" | "lower-set" | "upper-set" | "lower-delete" | "upper-delete" | "next";
  property: PropertyOperationState; conversion?: PrimitiveConversionState; raw?: SandboxValue;
  lowerValue?: SandboxValue; upperValue?: SandboxValue; lowerExists: boolean;
  length: number; lower: number; upper: number;
};

async function reverseArray(receiver: SandboxValue, options: ArrayMethodOptions): Promise<SandboxValue> {
  const frame = options.context?.reflectionFrame?.operation === "Array.reverse" ? options.context.reflectionFrame : undefined;
  const state: ArrayReverseState = frame?.state as unknown as ArrayReverseState | undefined
    ?? {receiver, phase: "init", property: {phase: "init"}, length: 0, lower: 0, upper: 0, lowerExists: false};
  if (frame !== undefined) frame.state = state as unknown as SandboxValue;
  const read = (key: PropertyKey) => options.context?.getProperty === undefined
    ? getSandboxDataProperty(state.receiver, key, options.budget)
    : options.context.getProperty(state.receiver, key, options.context.sourceReference, state.property);
  const release = retainValues(options.budget, () => [state.receiver, state.raw, state.lowerValue, state.upperValue, state.conversion?.hook]);
  try {
    if (state.phase === "init") {
      if (state.receiver === null || state.receiver === undefined) throw new TypeError("Array method requires a receiver.");
      if (typeof state.receiver !== "object") {
        state.receiver = createSandboxBox(state.receiver);
        options.budget.chargeDataUsage(measureSandboxData([state.receiver]));
      }
      state.phase = "length";
    }
    if (state.phase === "length") {
      state.raw = await read("length"); state.property = {phase: "init"}; state.phase = "length-number";
    }
    if (state.phase === "length-number") {
      const length = await sandboxNumber(state.raw, options.budget, options.context, false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
      state.length = Number.isNaN(length) || length <= 0 ? 0 : Math.min(Math.trunc(length), Number.MAX_SAFE_INTEGER);
      assertCollectionMutable(state.receiver as object);
      delete state.raw; delete state.conversion; state.phase = "loop";
    }
    while (state.lower < Math.floor(state.length / 2)) {
      if (state.phase === "loop") {
        options.budget.visitNode(); state.upper = state.length - state.lower - 1; state.phase = "lower-has";
      }
      if (state.phase === "lower-has") {
        state.lowerExists = await hasArrayElement(state.receiver as ArrayLikeValue, state.lower, options, state.property);
        state.property = {phase: "init"}; state.phase = state.lowerExists ? "lower-get" : "upper-has";
      }
      if (state.phase === "lower-get") {
        state.lowerValue = await read(state.lower); state.property = {phase: "init"}; state.phase = "upper-has";
      }
      if (state.phase === "upper-has") {
        const exists = await hasArrayElement(state.receiver as ArrayLikeValue, state.upper, options, state.property);
        state.property = {phase: "init"}; state.phase = exists ? "upper-get" : state.lowerExists ? "lower-delete" : "next";
      }
      if (state.phase === "upper-get") {
        state.upperValue = await read(state.upper); state.property = {phase: "init"}; state.phase = "lower-set";
      }
      if (state.phase === "lower-set") {
        await writeArrayProperty(state.receiver as ArrayLikeValue, state.lower, state.upperValue, options, state.property);
        state.property = {phase: "init"}; state.phase = state.lowerExists ? "upper-set" : "upper-delete";
      }
      if (state.phase === "lower-delete") {
        await deleteArrayElement(state.receiver as ArrayLikeValue, state.lower, options, state.property);
        state.property = {phase: "init"}; state.phase = "upper-set";
      }
      if (state.phase === "upper-set") {
        await writeArrayProperty(state.receiver as ArrayLikeValue, state.upper, state.lowerValue, options, state.property);
        state.property = {phase: "init"}; state.phase = "next";
      }
      if (state.phase === "upper-delete") {
        await deleteArrayElement(state.receiver as ArrayLikeValue, state.upper, options, state.property);
        state.property = {phase: "init"}; state.phase = "next";
      }
      delete state.lowerValue; delete state.upperValue; state.lower++; state.phase = "loop";
    }
    return budgetProducedValue(state.receiver, options.budget);
  } finally { release(); }
}

type ArrayRangeState = {
  receiver: SandboxValue; phase: "init" | "length" | "length-number" | "target" | "start" | "end" | "loop" | "has" | "get" | "set" | "delete";
  property: PropertyOperationState; conversion?: PrimitiveConversionState; raw?: SandboxValue; current?: SandboxValue;
  length: number; from: number; to: number; count: number; direction: number;
};

async function writeArrayRange(receiver: SandboxValue, method: "fill" | "copyWithin",
  args: readonly SandboxValue[], options: ArrayMethodOptions): Promise<SandboxValue> {
  const frame = options.context?.reflectionFrame?.operation === `Array.${method}` ? options.context.reflectionFrame : undefined;
  const state: ArrayRangeState = frame?.state as unknown as ArrayRangeState | undefined
    ?? {receiver, phase: "init", property: {phase: "init"}, length: 0, from: 0, to: 0, count: 0, direction: 1};
  if (frame !== undefined) frame.state = state as unknown as SandboxValue;
  const read = (key: PropertyKey) => options.context?.getProperty === undefined
    ? getSandboxDataProperty(state.receiver, key, options.budget)
    : options.context.getProperty(state.receiver, key, options.context.sourceReference, state.property);
  const release = retainValues(options.budget, () => [state.receiver, state.raw, state.current, state.conversion?.hook]);
  try {
    if (state.phase === "init") {
      if (state.receiver === null || state.receiver === undefined) throw new TypeError("Array method requires a receiver.");
      if (typeof state.receiver !== "object") {
        state.receiver = createSandboxBox(state.receiver);
        options.budget.chargeDataUsage(measureSandboxData([state.receiver]));
      }
      state.phase = "length";
    }
    if (state.phase === "length") {
      state.raw = await read("length"); state.property = {phase: "init"}; state.phase = "length-number";
    }
    if (state.phase === "length-number") {
      const length = await sandboxNumber(state.raw, options.budget, options.context, false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
      state.length = Number.isNaN(length) || length <= 0 ? 0 : Math.min(Math.trunc(length), Number.MAX_SAFE_INTEGER);
      assertCollectionMutable(state.receiver as object);
      delete state.raw; delete state.conversion; state.phase = method === "copyWithin" ? "target" : "start";
    }
    if (state.phase === "target") {
      const target = toIntegerOrInfinity(await sandboxNumber(args[0], options.budget, options.context, false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}));
      state.to = target < 0 ? Math.max(state.length + target, 0) : Math.min(target, state.length);
      delete state.conversion; state.phase = "start";
    }
    if (state.phase === "start") {
      const start = toIntegerOrInfinity(await sandboxNumber(args[1], options.budget, options.context, false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}));
      state.from = start < 0 ? Math.max(state.length + start, 0) : Math.min(start, state.length);
      if (method === "fill") state.to = state.from;
      delete state.conversion; state.phase = "end";
    }
    if (state.phase === "end") {
      const end = args[2] === undefined ? state.length : toIntegerOrInfinity(await sandboxNumber(args[2], options.budget, options.context, false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}));
      const final = end < 0 ? Math.max(state.length + end, 0) : Math.min(end, state.length);
      state.count = Math.min(final - state.from, state.length - state.to);
      if (method === "copyWithin" && state.from < state.to && state.to < state.from + state.count) {
        state.direction = -1; state.from += state.count - 1; state.to += state.count - 1;
      }
      delete state.conversion; state.phase = "loop";
    }
    while (state.count > 0) {
      if (state.phase === "loop") {
        if (method === "copyWithin") options.budget.visitNode();
        state.phase = method === "fill" ? "set" : "has";
      }
      if (state.phase === "has") {
        const present = await hasArrayElement(state.receiver as ArrayLikeValue, state.from, options, state.property);
        state.property = {phase: "init"}; state.phase = present ? "get" : "delete";
      }
      if (state.phase === "get") {
        state.current = await read(state.from); state.property = {phase: "init"}; state.phase = "set";
      }
      if (state.phase === "set")
        await writeArrayProperty(state.receiver as ArrayLikeValue, state.to, method === "fill" ? args[0] : state.current, options, state.property);
      else if (state.phase === "delete")
        await deleteArrayElement(state.receiver as ArrayLikeValue, state.to, options, state.property);
      state.property = {phase: "init"}; delete state.current;
      state.from += state.direction; state.to += state.direction; state.count--; state.phase = "loop";
    }
    return budgetProducedValue(state.receiver, options.budget);
  } finally { release(); }
}

type ArrayConcatState = {
  receiver: SandboxValue; phase: "init" | "species" | "item" | "spread" | "single" | "length" | "length-number" | "loop" | "has" | "get" | "define" | "next" | "next-item" | "result-length";
  property: PropertyOperationState; conversion?: PrimitiveConversionState; species?: ArraySpeciesState;
  result?: SandboxValue & object; entry?: SandboxValue; raw?: SandboxValue; current?: SandboxValue;
  item: number; index: number; targetIndex: number; length: number;
};

async function concatArray(receiver: SandboxValue, args: readonly SandboxValue[], options: ArrayMethodOptions): Promise<SandboxValue> {
  const frame = options.context?.reflectionFrame?.operation === "Array.concat" ? options.context.reflectionFrame : undefined;
  const state: ArrayConcatState = frame?.state as unknown as ArrayConcatState | undefined
    ?? {receiver, phase: "init", property: {phase: "init"}, item: 0, index: 0, targetIndex: 0, length: 0};
  if (frame !== undefined) frame.state = state as unknown as SandboxValue;
  const read = (key: PropertyKey) => options.context?.getProperty === undefined
    ? getSandboxDataProperty(state.entry, key, options.budget)
    : options.context.getProperty(state.entry, key, options.context.sourceReference, state.property);
  const release = retainValues(options.budget, () => [state.receiver, state.result, state.entry, state.raw, state.current,
    state.conversion?.hook, state.species?.candidate]);
  try {
    if (state.phase === "init") {
      if (state.receiver === null || state.receiver === undefined) throw new TypeError("Array method requires a receiver.");
      if (typeof state.receiver !== "object") {
        state.receiver = createSandboxBox(state.receiver);
        options.budget.chargeDataUsage(measureSandboxData([state.receiver]));
      }
      state.phase = "species";
    }
    if (state.phase === "species") {
      state.result = await arraySpeciesCreate(state.receiver as ArrayLikeValue, 0, options,
        state.species ??= {phase: "constructor", property: {phase: "init"}});
      delete state.species; state.phase = "item";
    }
    for (;;) {
      if (state.phase === "item") {
        if (state.item > args.length) { state.phase = "result-length"; break; }
        state.entry = state.item === 0 ? state.receiver : args[state.item - 1];
        state.phase = "spread";
      }
      if (state.phase === "spread") {
        let spread = false;
        if (state.entry !== null && (typeof state.entry === "object" || typeof state.entry === "function")) {
          const flag = await read(Symbol.isConcatSpreadable);
          spread = flag === undefined ? sandboxIsArray(state.entry, options.budget) : Boolean(flag);
        }
        state.property = {phase: "init"}; state.phase = spread ? "length" : "single";
      }
      if (state.phase === "single") {
        await defineArrayResult(state.result!, state.targetIndex, state.entry, options, state.property);
        state.property = {phase: "init"}; state.targetIndex++; state.phase = "next-item";
      }
      if (state.phase === "length") {
        state.raw = await read("length"); state.property = {phase: "init"}; state.phase = "length-number";
      }
      if (state.phase === "length-number") {
        const length = await sandboxNumber(state.raw, options.budget, options.context, false,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
        state.length = Number.isNaN(length) || length <= 0 ? 0 : Math.min(Math.trunc(length), Number.MAX_SAFE_INTEGER);
        const total = state.targetIndex + state.length;
        if (total > Number.MAX_SAFE_INTEGER) throw new TypeError("Array result exceeds the safe integer limit.");
        if (Array.isArray(state.result)) options.budget.allocateArrayLength(total);
        delete state.raw; delete state.conversion; state.index = 0; state.phase = "loop";
      }
      if (state.phase === "loop") {
        if (state.index >= state.length) state.phase = "next-item";
        else { options.budget.visitNode(); state.phase = "has"; }
      }
      if (state.phase === "has") {
        const present = await hasArrayElement(state.entry as ArrayLikeValue, state.index, options, state.property);
        state.property = {phase: "init"}; state.phase = present ? "get" : "next";
      }
      if (state.phase === "get") {
        state.current = await read(state.index); state.property = {phase: "init"}; state.phase = "define";
      }
      if (state.phase === "define") {
        await defineArrayResult(state.result!, state.targetIndex, state.current, options, state.property);
        state.property = {phase: "init"}; state.phase = "next";
      }
      if (state.phase === "next") {
        delete state.current; state.index++; state.targetIndex++; state.phase = "loop";
      }
      if (state.phase === "next-item") { delete state.entry; state.item++; state.phase = "item"; }
      if (state.phase === "result-length") break;
    }
    await setSandboxProperty(state.result!, "length", state.targetIndex, options.budget, true, options.context, true, state.property);
    return budgetProducedValue(state.result, options.budget);
  } finally { release(); }
}

type ArrayCopyState = {
  receiver: SandboxValue; phase: "init" | "length" | "length-number" | "start" | "delete" | "create" | "loop" | "get";
  property: PropertyOperationState; conversion?: PrimitiveConversionState; raw?: SandboxValue;
  result?: SandboxArray; length: number; first: number; deleted: number; index: number;
};

async function copyArray(receiver: SandboxValue, method: "toReversed" | "toSpliced" | "with",
  args: readonly SandboxValue[], options: ArrayMethodOptions): Promise<SandboxValue> {
  const frame = options.context?.reflectionFrame?.operation === `Array.${method}` ? options.context.reflectionFrame : undefined;
  const state: ArrayCopyState = frame?.state as unknown as ArrayCopyState | undefined
    ?? {receiver, phase: "init", property: {phase: "init"}, length: 0, first: 0, deleted: 0, index: 0};
  if (frame !== undefined) frame.state = state as unknown as SandboxValue;
  const read = (key: PropertyKey) => options.context?.getProperty === undefined
    ? getSandboxDataProperty(state.receiver, key, options.budget)
    : options.context.getProperty(state.receiver, key, options.context.sourceReference, state.property);
  const release = retainValues(options.budget, () => [state.receiver, state.raw, state.result, state.conversion?.hook]);
  const inserted = method === "toSpliced" ? Math.max(args.length - 2, 0) : 0;
  try {
    if (state.phase === "init") {
      if (state.receiver === null || state.receiver === undefined) throw new TypeError("Array method requires a receiver.");
      if (typeof state.receiver !== "object") {
        state.receiver = createSandboxBox(state.receiver);
        options.budget.chargeDataUsage(measureSandboxData([state.receiver]));
      }
      state.phase = "length";
    }
    if (state.phase === "length") {
      state.raw = await read("length"); state.property = {phase: "init"}; state.phase = "length-number";
    }
    if (state.phase === "length-number") {
      const length = await sandboxNumber(state.raw, options.budget, options.context, false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
      state.length = Number.isNaN(length) || length <= 0 ? 0 : Math.min(Math.trunc(length), Number.MAX_SAFE_INTEGER);
      delete state.raw; delete state.conversion; state.phase = method === "toReversed" ? "create" : "start";
    }
    if (state.phase === "start") {
      const start = toIntegerOrInfinity(method === "with" && options.context === undefined ? args[0]
        : await sandboxNumber(args[0], options.budget, options.context, false,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}));
      if (method === "with") {
        state.first = start < 0 ? state.length + start : start;
        if (state.first < 0 || state.first >= state.length) throw new RangeError("Invalid index");
        state.phase = "create";
      } else {
        state.first = start < 0 ? Math.max(state.length + start, 0) : Math.min(start, state.length);
        state.phase = "delete";
      }
      delete state.conversion;
    }
    if (state.phase === "delete") {
      state.deleted = args.length === 0 ? 0 : args.length === 1 ? state.length - state.first
        : Math.min(Math.max(toIntegerOrInfinity(await sandboxNumber(args[1], options.budget, options.context, false,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined})), 0), state.length - state.first);
      delete state.conversion; state.phase = "create";
    }
    if (state.phase === "create") {
      const length = state.length - state.deleted + inserted;
      if (length > Number.MAX_SAFE_INTEGER) throw new TypeError("Array-like length exceeds the safe integer limit.");
      state.result = createDefaultArray(length, options.budget); state.phase = "loop";
    }
    while (state.index < state.result!.length) {
      if (state.phase === "loop") { options.budget.visitNode(); state.phase = "get"; }
      state.result![state.index] = method === "with" && state.index === state.first ? args[1]
        : method === "toSpliced" && state.index >= state.first && state.index < state.first + inserted
          ? args[state.index - state.first + 2]
          : await read(method === "toReversed" ? state.length - state.index - 1
            : method === "toSpliced" && state.index >= state.first ? state.index - inserted + state.deleted : state.index);
      state.property = {phase: "init"}; state.index++; state.phase = "loop";
    }
    return budgetProducedValue(state.result, options.budget);
  } finally { release(); }
}

type ArraySliceState = {
  receiver: SandboxValue; phase: "init" | "length" | "length-number" | "start" | "end" | "species" | "loop" | "has" | "get" | "define" | "next" | "result-length";
  property: PropertyOperationState; conversion?: PrimitiveConversionState; species?: ArraySpeciesState;
  raw?: SandboxValue; current?: SandboxValue; result?: SandboxValue & object;
  length: number; first: number; count: number; index: number;
};

async function sliceArray(receiver: SandboxValue, args: readonly SandboxValue[], options: ArrayMethodOptions): Promise<SandboxValue> {
  const frame = options.context?.reflectionFrame?.operation === "Array.slice" ? options.context.reflectionFrame : undefined;
  const state: ArraySliceState = frame?.state as unknown as ArraySliceState | undefined
    ?? {receiver, phase: "init", property: {phase: "init"}, length: 0, first: 0, count: 0, index: 0};
  if (frame !== undefined) frame.state = state as unknown as SandboxValue;
  const read = (key: PropertyKey) => options.context?.getProperty === undefined
    ? getSandboxDataProperty(state.receiver, key, options.budget)
    : options.context.getProperty(state.receiver, key, options.context.sourceReference, state.property);
  const release = retainValues(options.budget, () => [state.receiver, state.raw, state.current, state.result,
    state.conversion?.hook, state.species?.candidate]);
  try {
    if (state.phase === "init") {
      if (state.receiver === null || state.receiver === undefined) throw new TypeError("Array method requires a receiver.");
      if (typeof state.receiver !== "object") {
        state.receiver = createSandboxBox(state.receiver);
        options.budget.chargeDataUsage(measureSandboxData([state.receiver]));
      }
      state.phase = "length";
    }
    if (state.phase === "length") {
      state.raw = await read("length"); state.property = {phase: "init"}; state.phase = "length-number";
    }
    if (state.phase === "length-number") {
      const length = await sandboxNumber(state.raw, options.budget, options.context, false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
      state.length = Number.isNaN(length) || length <= 0 ? 0 : Math.min(Math.trunc(length), Number.MAX_SAFE_INTEGER);
      delete state.raw; delete state.conversion; state.phase = "start";
    }
    if (state.phase === "start") {
      const start = toIntegerOrInfinity(await sandboxNumber(args[0], options.budget, options.context, false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}));
      state.first = start < 0 ? Math.max(state.length + start, 0) : Math.min(start, state.length);
      delete state.conversion; state.phase = "end";
    }
    if (state.phase === "end") {
      const end = args[1] === undefined ? state.length : toIntegerOrInfinity(await sandboxNumber(args[1], options.budget, options.context, false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}));
      const final = end < 0 ? Math.max(state.length + end, 0) : Math.min(end, state.length);
      state.count = Math.max(final - state.first, 0);
      delete state.conversion; state.phase = "species";
    }
    if (state.phase === "species") {
      state.result = await arraySpeciesCreate(state.receiver as ArrayLikeValue, state.count, options,
        state.species ??= {phase: "constructor", property: {phase: "init"}});
      delete state.species; state.phase = "loop";
    }
    while (state.index < state.count) {
      if (state.phase === "loop") { options.budget.visitNode(); state.phase = "has"; }
      if (state.phase === "has") {
        const present = await hasArrayElement(state.receiver as ArrayLikeValue, state.first + state.index, options, state.property);
        state.property = {phase: "init"}; state.phase = present ? "get" : "next";
      }
      if (state.phase === "get") {
        state.current = await read(state.first + state.index);
        state.property = {phase: "init"}; state.phase = "define";
      }
      if (state.phase === "define") {
        await defineArrayResult(state.result!, state.index, state.current, options, state.property);
        state.property = {phase: "init"}; state.phase = "next";
      }
      if (state.phase === "next") { state.index++; delete state.current; state.phase = "loop"; }
    }
    state.phase = "result-length";
    await setSandboxProperty(state.result!, "length", state.count, options.budget, true, options.context, true, state.property);
    return budgetProducedValue(state.result, options.budget);
  } finally { release(); }
}

type ArrayLookupState = {
  receiver: SandboxValue; phase: "init" | "length" | "length-number" | "start" | "loop" | "has" | "get";
  property: PropertyOperationState; conversion?: PrimitiveConversionState; raw?: SandboxValue;
  length: number; index: number;
};

async function lookupArray(receiver: SandboxValue, method: "includes" | "indexOf" | "lastIndexOf" | "at",
  args: readonly SandboxValue[], options: ArrayMethodOptions): Promise<SandboxValue> {
  const frame = options.context?.reflectionFrame?.operation === `Array.${method}` ? options.context.reflectionFrame : undefined;
  const state: ArrayLookupState = frame?.state as unknown as ArrayLookupState | undefined
    ?? {receiver, phase: "init", property: {phase: "init"}, length: 0, index: 0};
  if (frame !== undefined) frame.state = state as unknown as SandboxValue;
  const read = (key: PropertyKey) => options.context?.getProperty === undefined
    ? getSandboxDataProperty(state.receiver, key, options.budget)
    : options.context.getProperty(state.receiver, key, options.context.sourceReference, state.property);
  const release = retainValues(options.budget, () => [state.receiver, state.raw, state.conversion?.hook]);
  const reverse = method === "lastIndexOf", includes = method === "includes";
  try {
    if (state.phase === "init") {
      if (state.receiver === null || state.receiver === undefined) throw new TypeError("Array method requires a receiver.");
      if (typeof state.receiver !== "object") {
        state.receiver = createSandboxBox(state.receiver);
        options.budget.chargeDataUsage(measureSandboxData([state.receiver]));
      }
      state.phase = "length";
    }
    if (state.phase === "length") {
      state.raw = await read("length"); state.property = {phase: "init"}; state.phase = "length-number";
    }
    if (state.phase === "length-number") {
      const length = await sandboxNumber(state.raw, options.budget, options.context, false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
      state.length = Number.isNaN(length) || length <= 0 ? 0 : Math.min(Math.trunc(length), Number.MAX_SAFE_INTEGER);
      delete state.raw; delete state.conversion; state.phase = "start";
    }
    if (state.length === 0 && method !== "at") return includes ? false : -1;
    if (state.phase === "start") {
      const start = reverse && args.length < 2 ? state.length - 1
        : toIntegerOrInfinity(await sandboxNumber(args[method === "at" ? 0 : 1], options.budget, options.context, false,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}));
      state.index = method === "at" ? start < 0 ? state.length + start : start
        : reverse ? Math.min(start < 0 ? state.length + start : start, state.length - 1)
        : start < 0 ? Math.max(state.length + start, 0) : start;
      delete state.conversion; state.phase = "loop";
    }
    if (method === "at") return state.index < 0 || state.index >= state.length
      ? undefined : budgetProducedValue(await read(state.index), options.budget);
    while (state.index >= 0 && state.index < state.length) {
      if (state.phase === "loop") {
        options.budget.visitNode(); state.phase = includes ? "get" : "has";
      }
      if (state.phase === "has") {
        const present = await hasArrayElement(state.receiver as ArrayLikeValue, state.index, options, state.property);
        state.property = {phase: "init"};
        if (!present) { state.index += reverse ? -1 : 1; state.phase = "loop"; continue; }
        state.phase = "get";
      }
      const entry = await read(state.index);
      state.property = {phase: "init"};
      if (entry === args[0] || includes && Number.isNaN(entry) && Number.isNaN(args[0])) return includes ? true : state.index;
      state.index += reverse ? -1 : 1; state.phase = "loop";
    }
    return includes ? false : -1;
  } finally { release(); }
}

type ArrayCallbackState = {
  receiver: SandboxValue; phase: "init" | "length" | "length-number" | "species" | "loop" | "has" | "get" | "call" | "result" | "define" | "next" |
    "flat-length" | "flat-length-number" | "flat-loop" | "flat-has" | "flat-get" | "flat-define";
  property: PropertyOperationState; conversion?: PrimitiveConversionState; species?: ArraySpeciesState;
  length: number; index: number; targetIndex: number; raw?: SandboxValue; current?: SandboxValue; mapped?: SandboxValue;
  result?: SandboxValue & object; accumulator?: SandboxValue; initialized?: boolean; flatLength?: number; flatIndex?: number; flatEntry?: SandboxValue;
};

async function iterateArrayCallback(state: ArrayCallbackState, method: ArrayMethodName, args: readonly SandboxValue[],
  options: ArrayMethodOptions, stack: readonly string[]): Promise<SandboxValue> {
  const receiver = state.receiver as ArrayLikeValue;
  const reverse = method === "findLast" || method === "findLastIndex" || method === "reduceRight";
  const direction = reverse ? -1 : 1;
  const finding = method === "find" || method === "findIndex" || method === "findLast" || method === "findLastIndex";
  const reducing = method === "reduce" || method === "reduceRight";
  const producing = method === "map" || method === "filter" || method === "flatMap";
  const read = (object: SandboxValue, key: PropertyKey) => options.context?.getProperty === undefined
    ? getSandboxDataProperty(object, key, options.budget)
    : options.context.getProperty(object, key, options.context.sourceReference, state.property);
  const release = retainValues(options.budget, () => [state.receiver, state.result, ...(method === "filter" || finding ? [state.current] : []), state.mapped,
    state.accumulator, state.flatEntry, state.raw, state.conversion?.hook, state.species?.candidate]);
  try {
    if (state.phase === "length") {
      state.raw = await read(receiver, "length");
      state.property = {phase: "init"};
      state.phase = "length-number";
    }
    if (state.phase === "length-number") {
      const number = await sandboxNumber(state.raw, options.budget, options.context, false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
      state.length = Number.isNaN(number) || number <= 0 ? 0 : Math.min(Math.trunc(number), Number.MAX_SAFE_INTEGER);
      delete state.raw; delete state.conversion;
      getRequiredCallback(method, args[0]);
      state.initialized = args.length > 1;
      if (reducing && state.initialized) state.accumulator = args[1];
      state.index = reverse ? state.length - 1 : 0;
      state.phase = producing ? "species" : "loop";
    }
    if (state.phase === "species") {
      state.result = await arraySpeciesCreate(receiver, method === "map" ? state.length : 0, options,
        state.species ??= {phase: "constructor", property: {phase: "init"}});
      delete state.species;
      state.phase = "loop";
    }
    for (;;) {
      if (state.phase === "loop") {
        if (state.index < 0 || state.index >= state.length) {
          if (producing) return budgetProducedValue(state.result, options.budget);
          if (reducing) {
            if (!state.initialized) throw new TypeError("Reduce of empty array with no initial value.");
            return budgetProducedValue(state.accumulator, options.budget);
          }
          return method === "some" ? false : method === "every" ? true : method === "findIndex" || method === "findLastIndex" ? -1 : undefined;
        }
        options.budget.visitNode();
        state.phase = finding ? "get" : "has";
      }
      if (state.phase === "has") {
        const present = await hasArrayElement(receiver, state.index, options, state.property);
        state.property = {phase: "init"};
        state.phase = present ? "get" : "next";
      }
      if (state.phase === "get") {
        state.current = await read(receiver, state.index);
        state.property = {phase: "init"};
        if (reducing && !state.initialized) {
          state.initialized = true; state.accumulator = state.current; state.phase = "next";
        } else state.phase = "call";
      }
      if (state.phase === "call") {
        state.mapped = await options.callClosure(args[0] as SandboxClosure, reducing
          ? [state.accumulator, state.current, state.index, receiver] : [state.current, state.index, receiver], stack,
          reducing ? undefined : args[1]);
        state.phase = "result";
      }
      if (state.phase === "result") {
        if (finding && state.mapped) return method === "findIndex" || method === "findLastIndex" ? state.index : budgetProducedValue(state.current, options.budget);
        if (method === "some" && state.mapped) return true;
        if (method === "every" && !state.mapped) return false;
        if (reducing) state.accumulator = state.mapped;
        state.phase = method === "map" || method === "filter" && state.mapped ? "define"
          : method === "flatMap" ? sandboxIsArray(state.mapped, options.budget) ? "flat-length" : "define" : "next";
      }
      if (state.phase === "define") {
        await defineArrayResult(state.result!, method === "map" ? state.index : state.targetIndex,
          method === "filter" ? state.current : state.mapped, options, state.property);
        state.property = {phase: "init"}; state.targetIndex++; state.phase = "next";
      }
      if (state.phase === "flat-length") {
        state.raw = await read(state.mapped, "length");
        state.property = {phase: "init"}; state.phase = "flat-length-number";
      }
      if (state.phase === "flat-length-number") {
        const number = await sandboxNumber(state.raw, options.budget, options.context, false,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
        state.flatLength = Number.isNaN(number) || number <= 0 ? 0 : Math.min(Math.trunc(number), Number.MAX_SAFE_INTEGER);
        delete state.raw; delete state.conversion;
        state.flatIndex = 0; state.phase = "flat-loop";
      }
      if (state.phase === "flat-loop") {
        if (state.flatIndex! >= state.flatLength!) state.phase = "next";
        else { options.budget.visitNode(); state.phase = "flat-has"; }
      }
      if (state.phase === "flat-has") {
        const present = await hasArrayElement(state.mapped as ArrayLikeValue, state.flatIndex!, options, state.property);
        state.property = {phase: "init"};
        if (present) state.phase = "flat-get";
        else { state.flatIndex!++; state.phase = "flat-loop"; }
      }
      if (state.phase === "flat-get") {
        state.flatEntry = await read(state.mapped, state.flatIndex!);
        state.property = {phase: "init"}; state.phase = "flat-define";
      }
      if (state.phase === "flat-define") {
        await defineArrayResult(state.result!, state.targetIndex, state.flatEntry, options, state.property);
        state.property = {phase: "init"}; state.targetIndex++; state.flatIndex!++;
        delete state.flatEntry; state.phase = "flat-loop";
      }
      if (state.phase === "next") {
        state.index += direction;
        delete state.current; delete state.mapped;
        state.phase = "loop";
      }
    }
  } finally { release(); }
}

type ArrayFlatState = {
  receiver: SandboxValue; phase: "init" | "length" | "length-number" | "depth" | "species" | "loop" | "has" | "get" | "entry" | "child-length" | "child-length-number" | "define" | "next";
  property: PropertyOperationState; conversion?: PrimitiveConversionState; species?: ArraySpeciesState;
  raw?: SandboxValue; current?: SandboxValue; result?: SandboxValue & object;
  length: number; depth: number; targetIndex: number;
  levels: Array<{source: SandboxValue; length: number; depth: number; index: number}>;
};

async function flattenArray(receiver: SandboxValue, args: readonly SandboxValue[], options: ArrayMethodOptions): Promise<SandboxValue> {
  const frame = options.context?.reflectionFrame?.operation === "Array.flat" ? options.context.reflectionFrame : undefined;
  const state: ArrayFlatState = frame?.state as unknown as ArrayFlatState | undefined
    ?? {receiver, phase: "init", property: {phase: "init"}, length: 0, depth: 1, targetIndex: 0, levels: []};
  if (frame !== undefined) frame.state = state as unknown as SandboxValue;
  const read = (target: SandboxValue, key: PropertyKey) => options.context?.getProperty === undefined
    ? getSandboxDataProperty(target, key, options.budget)
    : options.context.getProperty(target, key, options.context.sourceReference, state.property);
  const release = retainValues(options.budget, () => [state.receiver, state.raw, state.current, state.result, state.levels,
    state.conversion?.hook, state.species?.candidate]);
  try {
    if (state.phase === "init") {
      if (state.receiver === null || state.receiver === undefined) throw new TypeError("Array method requires a receiver.");
      if (typeof state.receiver !== "object") {
        state.receiver = createSandboxBox(state.receiver);
        options.budget.chargeDataUsage(measureSandboxData([state.receiver]));
      }
      state.phase = "length";
    }
    if (state.phase === "length") {
      state.raw = await read(state.receiver, "length"); state.property = {phase: "init"}; state.phase = "length-number";
    }
    if (state.phase === "length-number") {
      const length = await sandboxNumber(state.raw, options.budget, options.context, false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
      state.length = Number.isNaN(length) || length <= 0 ? 0 : Math.min(Math.trunc(length), Number.MAX_SAFE_INTEGER);
      delete state.raw; delete state.conversion; state.phase = "depth";
    }
    if (state.phase === "depth") {
      state.depth = args[0] === undefined ? 1 : toIntegerOrInfinity(await sandboxNumber(args[0], options.budget, options.context, false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}));
      delete state.conversion; state.phase = "species";
    }
    if (state.phase === "species") {
      state.result = await arraySpeciesCreate(state.receiver as ArrayLikeValue, 0, options,
        state.species ??= {phase: "constructor", property: {phase: "init"}});
      delete state.species;
      state.levels.push({source: state.receiver, length: state.length, depth: state.depth, index: 0}); state.phase = "loop";
    }
    while (state.levels.length > 0) {
      const level = state.levels[state.levels.length - 1]!;
      if (state.phase === "loop") {
        if (level.index >= level.length) {state.levels.pop(); continue;}
        options.budget.visitNode(); state.phase = "has";
      }
      if (state.phase === "has") {
        const exists = await hasArrayElement(level.source as ArrayLikeValue, level.index, options, state.property);
        state.property = {phase: "init"}; state.phase = exists ? "get" : "next";
      }
      if (state.phase === "get") {
        state.current = await read(level.source, level.index); state.property = {phase: "init"}; state.phase = "entry";
      }
      if (state.phase === "entry")
        state.phase = level.depth > 0 && sandboxIsArray(state.current, options.budget) ? "child-length" : "define";
      if (state.phase === "child-length") {
        state.raw = await read(state.current, "length"); state.property = {phase: "init"}; state.phase = "child-length-number";
      }
      if (state.phase === "child-length-number") {
        const number = await sandboxNumber(state.raw, options.budget, options.context, false,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
        const length = Number.isNaN(number) || number <= 0 ? 0 : Math.min(Math.trunc(number), Number.MAX_SAFE_INTEGER);
        level.index++;
        state.levels.push({source: state.current, length, depth: level.depth - 1, index: 0});
        delete state.current; delete state.raw; delete state.conversion; state.phase = "loop";
        continue;
      }
      if (state.phase === "define") {
        await defineArrayResult(state.result!, state.targetIndex, state.current, options, state.property);
        state.property = {phase: "init"}; state.targetIndex++; state.phase = "next";
      }
      if (state.phase === "next") {level.index++; delete state.current; state.phase = "loop";}
    }
    return budgetProducedValue(state.result, options.budget);
  } finally { release(); }
}

type ArraySortState = {
  receiver: SandboxValue; result?: SandboxArray; values: SandboxValue[]; current?: SandboxValue; raw?: SandboxValue;
  phase: "init" | "length" | "length-number" | "collect" | "has" | "get" | "sort" | "compare" | "call" | "number" | "left" | "right" | "move" | "write" | "delete";
  property: PropertyOperationState; conversion?: PrimitiveConversionState; leftString?: string; comparison?: number;
  length: number; index: number; cursor: number; undefinedCount: number; lower?: number; probe?: number;
};

async function sortArray(state: ArraySortState, method: ArrayMethodName, comparator: SandboxClosure | undefined,
  options: ArrayMethodOptions, stack: readonly string[]): Promise<SandboxValue> {
  const receiver = state.receiver as ArrayLikeValue;
  const copying = method === "toSorted";
  const read = (key: PropertyKey) => options.context?.getProperty === undefined
    ? getSandboxDataProperty(receiver, key, options.budget)
    : options.context.getProperty(receiver, key, options.context.sourceReference, state.property);
  const release = retainValues(options.budget, () => [receiver, state.result, state.values, state.current, state.raw, state.leftString, state.conversion?.hook]);
  try {
    if (state.phase === "length") {
      state.raw = await read("length"); state.property = {phase: "init"}; state.phase = "length-number";
    }
    if (state.phase === "length-number") {
      const number = await sandboxNumber(state.raw, options.budget, options.context, false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
      state.length = Number.isNaN(number) || number <= 0 ? 0 : Math.min(Math.trunc(number), Number.MAX_SAFE_INTEGER);
      delete state.raw; delete state.conversion;
      if (!copying && state.length <= 1) return budgetProducedValue(receiver, options.budget);
      if (copying) state.result = createDefaultArray(state.length, options.budget);
      state.phase = "collect";
    }
    for (;;) {
      if (state.phase === "collect") {
        if (state.index >= state.length) {state.index = 1; state.phase = "sort";}
        else {options.budget.visitNode(); state.phase = copying ? "get" : "has";}
      }
      if (state.phase === "has") {
        const present = await hasArrayElement(receiver, state.index, options, state.property);
        state.property = {phase: "init"};
        if (present) state.phase = "get";
        else {state.index++; state.phase = "collect";}
      }
      if (state.phase === "get") {
        const entry = await read(state.index);
        if (entry === undefined) state.undefinedCount++;
        else state.values.push(entry);
        state.property = {phase: "init"}; state.index++; state.phase = "collect";
      }
      if (state.phase === "sort") {
        if (state.index >= state.values.length) {state.index = 0; state.phase = "write";}
        else {state.current = state.values[state.index]; state.cursor = state.index - 1; state.lower = 0; state.phase = "compare";}
      }
      if (state.phase === "compare") {
        if ((state.lower ?? 0) > state.cursor) {
          state.values[state.cursor + 1] = state.current;
          delete state.current; delete state.lower; delete state.probe; state.index++; state.phase = "sort";
        } else {
          state.probe = Math.floor(((state.lower ?? 0) + state.cursor) / 2);
          options.budget.visitNode(); state.phase = comparator === undefined ? "left" : "call";
        }
      }
      if (state.phase === "call") {
        state.raw = await options.callClosure(comparator!, [state.values[state.probe ?? state.cursor], state.current], stack);
        state.phase = "number";
      }
      if (state.phase === "number") {
        const number = await sandboxNumber(state.raw, options.budget, options.context, false,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
        state.comparison = Number.isNaN(number) ? 0 : number;
        delete state.raw; delete state.conversion; state.phase = "move";
      }
      if (state.phase === "left") {
        state.leftString = await sandboxString(state.values[state.probe ?? state.cursor], options.budget, options.context, new Set(),
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
        delete state.conversion; state.phase = "right";
      }
      if (state.phase === "right") {
        const right = await sandboxString(state.current, options.budget, options.context, new Set(),
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
        state.comparison = state.leftString! < right ? -1 : state.leftString! > right ? 1 : 0;
        delete state.leftString; delete state.conversion; state.phase = "move";
      }
      if (state.phase === "move") {
        // Older checkpoints compare at cursor and may already have shifted its suffix.
        const probe = state.probe ?? state.cursor;
        if (state.comparison! > 0) {
          for (let index = state.cursor; index >= probe; index--) {
            options.budget.visitNode(); state.values[index + 1] = state.values[index];
          }
          state.cursor = probe - 1;
        } else state.lower = probe + 1;
        delete state.comparison; delete state.probe; state.phase = "compare";
      }
      if (state.phase === "write") {
        if (state.index < state.values.length + state.undefinedCount) {
          await writeArrayProperty(state.result ?? receiver, state.index,
            state.index < state.values.length ? state.values[state.index] : undefined, options, state.property);
          state.property = {phase: "init"}; state.index++;
        } else state.phase = "delete";
      }
      if (state.phase === "delete") {
        if (copying || state.index >= state.length) return budgetProducedValue(state.result ?? receiver, options.budget);
        await deleteArrayElement(receiver, state.index, options, state.property);
        state.property = {phase: "init"}; state.index++;
      }
    }
  } finally { release(); }
}

function createDefaultArray(length: number, budget: Budget): SandboxArray {
  budget.allocateArrayLength(length);
  const result = new Array(length) as SandboxArray;
  const prototype = getSandboxPrototype(result, budget);
  if (prototype !== null) setSandboxPrototype(result, prototype, budget);
  return result;
}

function budgetProducedValue(value: SandboxValue, budget: Budget): SandboxValue {
  if (typeof value === "object" && value !== null) value = arrayLikeSources.get(value) ?? value;
  allocateProducedValue(value, budget, new WeakSet());
  return value;
}

function allocateProducedValue(value: SandboxValue, budget: Budget, seen: WeakSet<object>): void {
  if (typeof value === "string") {
    budget.allocateString(value);
    return;
  }

  if (Array.isArray(value)) {
    budget.allocateArrayLength(value.length);

    if (seen.has(value)) {
      return;
    }

    seen.add(value);
    for (const key of Object.getOwnPropertyNames(value)) {
      if (getArrayIndex(key) === undefined) continue;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor !== undefined && "value" in descriptor)
        allocateProducedValue(descriptor.value, budget, seen);
    }

    return;
  }

  if (isSandboxMap(value)) {
    budget.allocateCollectionEntries(value.entries.size);
    if (seen.has(value)) {
      return;
    }
    seen.add(value);
    for (const [key, entry] of value.entries) {
      allocateProducedValue(key, budget, seen);
      allocateProducedValue(entry, budget, seen);
    }
    return;
  }

  if (isSandboxSet(value)) {
    budget.allocateCollectionEntries(value.values.size);
    if (seen.has(value)) {
      return;
    }
    seen.add(value);
    for (const entry of value.values) {
      allocateProducedValue(entry, budget, seen);
    }
    return;
  }

  if (
    typeof value !== "object" ||
    value === null ||
    isSandboxClosure(value) ||
    isSandboxMap(value) ||
    isSandboxSet(value) ||
    isSandboxPromise(value)
  ) {
    return;
  }

  if (seen.has(value)) {
    return;
  }

  seen.add(value);
  for (const entry of Object.values(value)) {
    allocateProducedValue(entry, budget, seen);
  }
}

function toIntegerOrInfinity(value: SandboxValue): number {
  const number = Number(value);

  if (Number.isNaN(number) || Object.is(number, 0) || Object.is(number, -0)) {
    return 0;
  }

  if (!Number.isFinite(number)) {
    return number;
  }

  return Math.trunc(number);
}
