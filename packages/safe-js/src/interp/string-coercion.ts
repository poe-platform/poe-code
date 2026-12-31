import type {PropertyOperationState} from "./property-operation-state.js";
import {createNativeStringFrame, type NativeStringFrame} from "./native-string-frame.js";
import { sandboxErrorTypes } from "../error/shape.js";
import { getGeneratorProperties } from "./generator-properties.js";
import { readPropertyDescriptor } from "./accessors.js";
import { guestProxyStates } from "./guest-proxy.js";
import { sandboxGetProperty } from "./guest-proxy-get.js";
import { dateString, dateTime, isSandboxDate } from "./date.js";
import {isFatalSandboxError, resumableBudgetErrors, type Budget} from "./budget.js";
import { invokeBuiltinClosure } from "./builtin-call.js";
import { typedArrayStorage, isNumericTypedArray } from "./typed-array.js";
import { assertSandboxDataDepth } from "../graph-depth.js";
import { isGuestHostObject } from "./host-capabilities.js";
import { collectionIteratorState, isSandboxCollectionIterator } from "./collection-iterator.js";
import { isSandboxRegExpIterator } from "./regexp-iterator.js";
import {
  getGuestFunctionProperties,
  getSandboxPrototype,
  hasExplicitSandboxPrototype,
  isGuestClosure
} from "./object-model.js";
import { regexToString } from "./methods/regex.js";
import { retainValues } from "./resources.js";
import { functionString } from "./function-string.js";
import { boxedValue, createSandboxBox, isSandboxBox } from "./boxed.js";
import {
  measureSandboxData,
  isSandboxClosure,
  isSandboxPromise,
  getPromiseProperties,
  isSandboxMap,
  isSandboxSet,
  isSandboxRegex,
  getRegexProperties,
  getCollectionProperties,
  isSandboxGenerator,
  type SandboxCallContext,
  type SandboxPrimitive,
  type SandboxValue
} from "./values.js";

export type PrimitiveConversionState<T = SandboxValue> = {
  phase: "exotic-get" | "exotic-call" | "ordinary-get" | "ordinary-call";
  index: number;
  hook: T;
  property?: T;
  visited?: true;
  fallback?: "string" | "value";
};

const defaultStringHook = Symbol("defaultStringHook");
const defaultValueHook = Symbol("defaultValueHook");
const joiningArrays = new WeakSet<object>();

export function sandboxNumber(value: SandboxValue, budget: Budget, context?: SandboxCallContext, allowBigInt = false, progress?: PrimitiveConversionState): number | Promise<number> {
  const convert = (primitive: SandboxPrimitive): number => {
    if (typeof primitive === "bigint" && !allowBigInt) throw new TypeError("Cannot convert a BigInt value to a number");
    return Number(primitive);
  };
  if (value === null || typeof value !== "object") {
    if (typeof value === "function") throw new TypeError("Expected a sandbox value.");
    return convert(value);
  }
  return objectToPrimitive(value, budget, context, new Set(), "number", false, progress).then(convert);
}

export function sandboxString(
  value: SandboxValue,
  budget: Budget,
  context?: SandboxCallContext,
  joining = new Set<object>(),
  progress?: PrimitiveConversionState
): string | Promise<string> {
  if (typeof value === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
  if (value === null || typeof value !== "object") {
    if (typeof value === "function") throw new TypeError("Expected a sandbox value.");
    return budget.allocateString(String(value));
  }
  return objectToPrimitive(value, budget, context, joining, "string", false, progress)
    .then(primitive => {
      if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
      return budget.allocateString(String(primitive));
    });
}

export async function arrayJoin(receiver: SandboxValue, separator: SandboxValue, budget: Budget, context?: SandboxCallContext): Promise<string> {
  const state = context?.nativeStringFrame ?? createNativeStringFrame("array-join", receiver);
  const release = retainValues(budget, () => [state as unknown as SandboxValue, separator]);
  try {
    if (state.phase === "init") {
      if (receiver === null || receiver === undefined) throw new TypeError("Array method requires a receiver.");
      if (typeof receiver !== "object") {
        state.receiver = createSandboxBox(receiver);
        budget.chargeDataUsage(measureSandboxData([state.receiver]));
      }
      state.phase = "length";
    }
    if (state.phase === "length") {
      state.value = await readCoercionProperty(state.receiver as SandboxValue & object, "length", context,
        (state.property ??= {phase: "init"}) as PropertyOperationState);
      delete state.property;
      state.phase = "length-number";
    }
    if (state.phase === "length-number") {
      const length = await sandboxNumber(state.value, budget, context, false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
      delete state.conversion;
      state.length = Number.isNaN(length) || length <= 0 ? 0 : Math.min(Math.trunc(length), Number.MAX_SAFE_INTEGER);
      state.value = undefined;
      state.phase = "separator";
    }
    if (state.phase === "separator") {
      const primitive = separator !== null && typeof separator === "object"
        ? await objectToPrimitive(separator, budget, context, new Set(), "string", false,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : separator;
      if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
      state.separator = separator === undefined ? "," : String(primitive);
      delete state.conversion;
      state.phase = separator === undefined ? "step" : "separator-admit";
    }
    if (state.phase === "separator-admit") {
      budget.allocateString(state.separator);
      state.phase = "step";
    }
    return await joinSandboxArray(state.receiver as SandboxValue & object, state.length, state.separator, budget, context, new Set(), state);
  } catch (error) {
    if (context?.nativeStringFrame === state && state.phase === "separator-admit" &&
        isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
    throw error;
  } finally {release();}
}

export async function joinSandboxArray(
  value: SandboxValue & object,
  length: number,
  separator: string,
  budget: Budget,
  context?: SandboxCallContext,
  joining = new Set<object>(),
  progress?: NativeStringFrame
): Promise<string> {
  if (joiningArrays.has(value)) return "";
  joiningArrays.add(value);
  const state = progress ?? {...createNativeStringFrame("array-join", value), phase: "step" as const, length, separator};
  const release = retainValues(budget, () => [value, state as unknown as SandboxValue]);
  try {
    while (state.index < length) {
      if (state.phase === "step") {budget.visitNode(); state.phase = "read";}
      if (state.phase === "read") {
        state.value = await readCoercionProperty(value, String(state.index), context,
          (state.property ??= {phase: "init"}) as PropertyOperationState);
        delete state.property;
        state.phase = "value";
      }
      if (state.phase === "value") {
        const item = state.value;
        const primitive = item !== null && typeof item === "object"
          ? await objectToPrimitive(item, budget, context, joining, "string", false,
            state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : item;
        if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
        state.value = item === null || item === undefined ? "" : String(primitive);
        delete state.conversion;
        state.phase = "value-admit";
      }
      if (state.phase === "value-admit") {
        const part = budget.allocateString(state.value as string);
        state.text += (state.index === 0 ? "" : separator) + part;
        state.value = undefined;
        state.phase = "append";
      }
      budget.allocateString(state.text);
      state.index++;
      state.phase = "step";
    }
    return state.text;
  } catch (error) {
    if (progress !== undefined && context?.nativeStringFrame === progress &&
        (state.phase === "value-admit" || state.phase === "append") &&
        isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
    throw error;
  } finally {
    release();
    joiningArrays.delete(value);
  }
}

export async function objectToPrimitive(
  value: SandboxValue & object,
  budget: Budget,
  context: SandboxCallContext | undefined,
  joining: Set<object>,
  hint: "string" | "number" | "default",
  ordinary = false,
  progress: PrimitiveConversionState = {phase: ordinary ? "ordinary-get" : "exotic-get", index: 0, hook: undefined}
): Promise<SandboxPrimitive> {
  const leaveCall = budget.enterCall();
  try {
    if (progress.visited !== true) {budget.visitNode(); progress.visited = true;}
    for (;;) {
      if (progress.phase === "exotic-get") {
        progress.hook = await conversionHook(value, Symbol.toPrimitive, budget, context,
          (progress.property ??= {phase: "init"}) as PropertyOperationState) as SandboxValue;
        delete progress.property;
        progress.phase = progress.hook === undefined || progress.hook === null ? "ordinary-get" : "exotic-call";
      }
      if (progress.phase === "exotic-call") {
        if (!isSandboxClosure(progress.hook)) throw new TypeError("Symbol.toPrimitive must be callable");
        const result = await invokeBuiltinClosure(progress.hook, [hint], budget, context, value);
        if (result === null || (typeof result !== "object" && typeof result !== "function")) return result;
        throw new TypeError("Cannot convert object to primitive value");
      }
      if (progress.index >= 2) throw new TypeError("Cannot convert object to primitive value");
      if (progress.phase === "ordinary-get") {
        const name = (hint === "string" ? ["toString", "valueOf"] : ["valueOf", "toString"])[progress.index]!;
        const hook = await conversionHook(value, name, budget, context,
          (progress.property ??= {phase: "init"}) as PropertyOperationState);
        delete progress.property;
        progress.fallback = hook === defaultStringHook ? "string" : hook === defaultValueHook ? "value" : undefined;
        progress.hook = progress.fallback === undefined ? hook as SandboxValue : undefined;
        progress.phase = "ordinary-call";
      }
      let result: SandboxValue;
      if (progress.fallback === "string") {
        result = await defaultToString(value, budget, context, joining);
      } else if (progress.fallback === "value") {
        result = isSandboxDate(value) ? dateTime(value) : isSandboxBox(value) ? boxedValue(value) : value;
      } else if (isSandboxClosure(progress.hook)) {
        result = await invokeBuiltinClosure(progress.hook, [], budget, context, value);
      } else {
        progress.index++;
        progress.phase = "ordinary-get";
        continue;
      }
      if (result === null || typeof result !== "object") {
        if (typeof result === "function") throw new TypeError("Expected a sandbox value.");
        return result;
      }
      progress.index++;
      progress.phase = "ordinary-get";
    }
  } finally {
    leaveCall();
  }
}

function conversionHook(
  value: SandboxValue & object,
  name: PropertyKey,
  budget: Budget,
  context?: SandboxCallContext,
  progress?: PropertyOperationState
): SandboxValue | Promise<SandboxValue> | typeof defaultStringHook | typeof defaultValueHook {
  if ((hasExplicitSandboxPrototype(value) || isSandboxBox(value) && getSandboxPrototype(value, budget) !== null) && context?.getProperty !== undefined)
    return context.getProperty(value, name, context.sourceReference, progress);
  const implicitBuiltin =
    !hasExplicitSandboxPrototype(value) &&
    ((Array.isArray(value) && getSandboxPrototype(value, budget) === null) ||
      isNumericTypedArray(value) ||
      sandboxErrorTypes.has(value) ||
      (isSandboxClosure(value) && getSandboxPrototype(value, budget) === null) ||
      isSandboxMap(value) ||
      isSandboxSet(value) ||
      isSandboxCollectionIterator(value) ||
      isSandboxRegExpIterator(value) ||
      isSandboxPromise(value) ||
      (isSandboxRegex(value) && getSandboxPrototype(value, budget) === null) ||
      isSandboxGenerator(value) ||
      isGuestHostObject(value));
  let current: object | null = value;
  let depth = 0;
  while (current !== null) {
    if (guestProxyStates.has(current))
      return context?.getProperty !== undefined ? context.getProperty(value, name, context.sourceReference, progress)
        : sandboxGetProperty(current as SandboxValue, name, value, budget, context, undefined, progress);
    const properties = isSandboxGenerator(current) ? getGeneratorProperties(current) : isSandboxPromise(current) ? getPromiseProperties(current) : isGuestClosure(current) ? getGuestFunctionProperties(current)
      : isSandboxRegex(current) ? getRegexProperties(current)
      : isSandboxMap(current) || isSandboxSet(current) ? getCollectionProperties(current) : current;
    const descriptor =
      properties === undefined ? undefined : Object.getOwnPropertyDescriptor(properties, name);
    if (descriptor !== undefined) {
      return context?.getProperty !== undefined ? context.getProperty(value, name, context.sourceReference, progress) : readPropertyDescriptor(descriptor, value, context);
    }
    const parent = getSandboxPrototype(current, budget);
    if (
      current === value &&
      (implicitBuiltin || (parent === null && !hasExplicitSandboxPrototype(value)))
    ) {
      if (name === "toString") return defaultStringHook;
      if (name === "valueOf") return defaultValueHook;
    }
    current = parent;
    if (current !== null) {
      budget.visitNode();
      assertSandboxDataDepth(++depth);
    }
  }
  return context?.getProperty?.(value, name, context.sourceReference, progress);
}

async function defaultToString(
  value: SandboxValue & object,
  budget: Budget,
  context: SandboxCallContext | undefined,
  joining: Set<object>
): Promise<SandboxValue> {
  if (isSandboxBox(value)) return budget.allocateString(String(boxedValue(value)));
  if (isSandboxClosure(value)) return budget.allocateString(functionString(value));
  if (isSandboxMap(value)) return "[object Map]";
  if (isSandboxSet(value)) return "[object Set]";
  if (isSandboxRegExpIterator(value)) return "[object RegExp String Iterator]";
  if (isSandboxCollectionIterator(value))
    return collectionIteratorState(value).collectionKind === "map"
      ? "[object Map Iterator]"
      : "[object Set Iterator]";
  if (isSandboxGenerator(value)) return "[object Generator]";
  if (isSandboxRegex(value)) return regexToString(value, budget, context);
  if (isSandboxDate(value)) return budget.allocateString(dateString(value));
  if (Array.isArray(value) || isNumericTypedArray(value)) {
    if (Object.hasOwn(value, "join")) {
      const join = await readCoercionProperty(value, "join", context);
      if (!isSandboxClosure(join))
        return isNumericTypedArray(value) ? `[object ${typedArrayStorage(value).Native.name}]` : "[object Array]";
      return invokeBuiltinClosure(join, [], budget, context, value);
    }
    const length = isNumericTypedArray(value) ? typedArrayStorage(value).length : value.length;
    return joinSandboxArray(value, length, ",", budget, context, joining);
  }
  if (sandboxErrorTypes.has(value)) {
    const nameValue = await readCoercionProperty(value, "name", context);
    const name =
      nameValue === undefined ? "Error" : await sandboxString(nameValue, budget, context, joining);
    const release = retainValues(budget, () => [name]);
    try {
      const messageValue = await readCoercionProperty(value, "message", context);
      const message =
        messageValue === undefined
          ? ""
          : await sandboxString(messageValue, budget, context, joining);
      return name === "" ? message : message === "" ? name : `${name}: ${message}`;
    } finally {
      release();
    }
  }
  return isSandboxPromise(value) ? "[object Promise]" : "[object Object]";
}

function readCoercionProperty(
  value: SandboxValue & object,
  name: string,
  context?: SandboxCallContext,
  progress?: PropertyOperationState
): SandboxValue | Promise<SandboxValue> {
  if (context?.getProperty !== undefined) return context.getProperty(value, name, context.sourceReference, progress);
  const descriptor = Object.getOwnPropertyDescriptor(value, name);
  return descriptor === undefined ? undefined : readPropertyDescriptor(descriptor, value, context);
}
