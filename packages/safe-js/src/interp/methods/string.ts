import {createRegexParseState, type RegexParseState} from "../regex/parse.js";
import {reflectionMethods, reflectionPaths, type ReflectionOperation} from "../reflection-frame.js";
import type {PropertyOperationState} from "../property-operation-state.js";
import type {PrimitiveConversionState} from "../string-coercion.js";
import type { Expression } from "../../parse.js";
import { types } from "#safe-js-platform";
import { Budget, isFatalSandboxError, resumableBudgetErrors } from "../budget.js";
import { invokeBuiltinClosure } from "../builtin-call.js";
import { CompileScope } from "../regex/compile-guard.js";
import { advanceStringIndex, normalizeLastIndex, createRegexMatchProgress, type RegexMatch, type RegexMatchProgress } from "../regex/engine.js";
import { objectToPrimitive, sandboxNumber, sandboxString } from "../string-coercion.js";
import { retainValues, runResources } from "../resources.js";
import { createIntrinsicArray, getSandboxDataProperty, getSandboxPropertyDescriptor, getSandboxPrototype, hasExplicitSandboxPrototype, hasRegexPropertyOverride, setSandboxPrototype } from "../object-model.js";
import { readPropertyDescriptor } from "../accessors.js";
import { createSandboxBox } from "../boxed.js";
import { setSandboxProperty } from "../interpreter.js";
import {
  createSandboxClosure,
  createSandboxRegex,
  getSandboxRegexPattern,
  isSandboxClosure,
  isSandboxRegex,
  measureSandboxData,
  type SandboxCallContext,
  type SandboxClosure,
  type SandboxRegex,
  type SandboxValue
} from "../values.js";
import { callRegexMethod, executeRegex, getRegexMember, regexExec, regexFlagProperties, regexSearch, toMatchArray, type RegexExecState } from "./regex.js";
import { restoreSandboxRegExpIterator } from "../regexp-iterator.js";
import { callStringLocale } from "./string-locale.js";
import { createStringHtml, stringHtmlMethods } from "./string-html.js";
import { callStringSearch } from "./string-search.js";
import { callStringTransform } from "./string-transform.js";
import { callStringWellFormed } from "./string-well-formed.js";
import { callStringRange } from "./string-range.js";
import { callStringPadding } from "./string-padding.js";

const nativeStringPrototype = String.prototype;
const nativeObjectPrototype = Object.prototype;
const nativeStringSplit = nativeStringPrototype.split;
const nativeSplitSymbol = Symbol.split;
const nativeSplitDescriptor = Object.getOwnPropertyDescriptor;
const nativeSplitPrototype = Object.getPrototypeOf;
const nativeSplitApply = Reflect.apply;
const nativeSplitArrayPrototype = Array.prototype;
const nativeSplitArrayIterator = nativeSplitArrayPrototype[Symbol.iterator];
const nativeSplitIteratorPrototype = Object.getPrototypeOf([][Symbol.iterator]());
const nativeSplitIteratorNext = nativeSplitIteratorPrototype.next;
const nativeSplitIteratorBase = Object.getPrototypeOf(nativeSplitIteratorPrototype);

const stringMethodLengths = {
  ...Object.fromEntries(Object.entries(stringHtmlMethods).map(([name, [, attribute]]) => [name, attribute === "" ? 0 : 1])) as Record<keyof typeof stringHtmlMethods, number>,
  at: 1,
  charAt: 1,
  charCodeAt: 1,
  codePointAt: 1,
  concat: 1,
  endsWith: 1,
  includes: 1,
  indexOf: 1,
  isWellFormed: 0,
  lastIndexOf: 1,
  localeCompare: 1,
  match: 1,
  matchAll: 1,
  normalize: 0,
  padEnd: 1,
  padStart: 1,
  repeat: 1,
  replace: 2,
  replaceAll: 2,
  slice: 2,
  search: 1,
  split: 2,
  startsWith: 1,
  substr: 2,
  substring: 2,
  toLowerCase: 0,
  toUpperCase: 0,
  toLocaleLowerCase: 0,
  toLocaleUpperCase: 0,
  toWellFormed: 0,
  trim: 0,
  trimEnd: 0,
  trimStart: 0
} as const;

type StringMethodName = keyof typeof stringMethodLengths;
export const stringMethodNames = new Set<StringMethodName>(Object.keys(stringMethodLengths) as StringMethodName[]);

export function getStringMember(
  value: string,
  property: string | number,
  realmBudget: Budget
): SandboxValue | undefined {
  const index = getStringIndex(property);
  if (index !== undefined) {
    return value[index];
  }

  if (property === "length") {
    return value.length;
  }

  if (!isStringMethodName(property)) {
    return undefined;
  }

  const operation = `String.${property}`;
  const method = createSandboxClosure({
    sandbox: true,
    guest: true,
    name: property,
    length: stringMethodLengths[property],
    call: async (args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const receiver = context?.thisValue;
      if (receiver === null || receiver === undefined) {
        throw new TypeError(`String#${property} requires a non-null receiver.`);
      }
      const retainedReceiver = {};
      if (property !== "replace" && property !== "replaceAll" && (typeof receiver !== "string" || !Object.hasOwn(reflectionPaths, operation)))
        budget.setRetainedValues(retainedReceiver, () => [receiver]);
      try {
        return await callStringMethod(
          receiver,
          property,
          args,
          budget,
          (closure, closureArgs) => invokeBuiltinClosure(closure, closureArgs, budget, context, undefined),
          context?.compilation,
          context
        );
      } finally {
        budget.setRetainedValues(retainedReceiver, undefined);
      }
    }
  });
  if (Object.hasOwn(reflectionPaths, operation)) reflectionMethods.set(method, operation as ReflectionOperation);
  return method;
}

export function getStringIndex(property: string | number): number | undefined {
  const index = typeof property === "number" ? property : Number(property);
  if (!Number.isInteger(index) || index < 0 || String(index) !== String(property)) {
    return undefined;
  }

  return index;
}

export function isStringMethodName(property: string | number): property is StringMethodName {
  return typeof property === "string" && stringMethodNames.has(property as StringMethodName);
}

export function validateStringMethodArguments(
  _methodName: StringMethodName,
  _args: readonly Expression[]
): void {}

type StringPatternDispatchState = {
  phase: "match" | "flags" | "flags-string" | "flags-admit" | "hook" | "call" | "fallback" | "value-admit";
  property: PropertyOperationState; conversion?: PrimitiveConversionState; raw?: SandboxValue;
  hook?: SandboxValue; value?: string; coercePattern?: boolean; overriddenRegex?: boolean; created?: CreatedPatternState; split?: StringSplitState;
};

export function callStringMethod(
  value: SandboxValue,
  methodName: StringMethodName,
  args: readonly SandboxValue[],
  budget: Budget,
  callClosure: (
    closure: SandboxClosure,
    args: readonly SandboxValue[]
  ) => Promise<SandboxValue> = async (closure, closureArgs) => await closure.call(closureArgs),
  parent?: CompileScope,
  context?: SandboxCallContext
): SandboxValue | Promise<SandboxValue> {
  if (value === null || value === undefined)
    throw new TypeError(`String#${methodName} requires a non-null receiver.`);
  if (Object.hasOwn(stringHtmlMethods, methodName))
    return createStringHtml(value, methodName as keyof typeof stringHtmlMethods, args[0], budget, context);
  if (methodName === "toLowerCase" || methodName === "toUpperCase" || methodName === "trim" || methodName === "trimStart" || methodName === "trimEnd")
    return callStringTransform(value, methodName, budget, context);
  if (methodName === "isWellFormed" || methodName === "toWellFormed") return callStringWellFormed(value, methodName, budget, context);
  if (methodName === "repeat" || methodName === "at" || methodName === "charAt" || methodName === "charCodeAt" || methodName === "codePointAt")
    return callStringIndexed(value, methodName, args, budget, context);
  if (methodName === "slice" || methodName === "substring" || methodName === "substr")
    return callStringRange(value, methodName, args, budget, context);
  if (methodName === "normalize") return callNormalize(value, args, budget, context);
  if (methodName === "padStart" || methodName === "padEnd") return callStringPadding(value, methodName, args, budget, context);
  if (methodName === "startsWith" || methodName === "endsWith" || methodName === "includes" || methodName === "indexOf" || methodName === "lastIndexOf")
    return callStringSearch(value, methodName, args, budget, context);
  if (methodName === "toLocaleLowerCase" || methodName === "toLocaleUpperCase" || methodName === "localeCompare")
    return callStringLocale(value, methodName, args, budget, context);
  if (methodName === "concat") return callConcat(value, args, budget, context);
  if (methodName === "replace" || methodName === "replaceAll")
    return callReplaceLikeMethod(value, methodName, args, budget, callClosure, context);
  const symbol = methodName === "match" ? Symbol.match
    : methodName === "search" ? Symbol.search
    : methodName === "matchAll" ? Symbol.matchAll
    : methodName === "split" ? Symbol.split : undefined;
  const frame = context?.reflectionFrame?.operation === `String.${methodName}` ? context.reflectionFrame : undefined;
  const state: StringPatternDispatchState | undefined = symbol === undefined ? undefined
    : frame?.state as unknown as StringPatternDispatchState | undefined ?? {phase: methodName === "matchAll" ? "match" : "hook", property: {phase: "init"}};
  if (frame !== undefined) frame.state = state as unknown as SandboxValue;
  const fallback = (coercePattern = false) => {
    if (state !== undefined) {if (state.phase !== "value-admit") state.phase = "fallback"; state.coercePattern = coercePattern;}
    const apply = (string: string) => {
      if (state?.phase === "value-admit") {
        try {budget.allocateString(string);}
        catch (error) {
          if (isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
          throw error;
        }
        state.phase = "fallback";
      }
      if (state !== undefined) {if (typeof value !== "string") state.value = string; delete state.conversion;}
      if ((coercePattern || !isSandboxRegex(args[0])) && (methodName === "match" || methodName === "matchAll" || methodName === "search"))
        return callStringPattern(string, methodName, args[0], budget, parent, context,
          state === undefined ? undefined : state.created ??= {phase: "source", property: {phase: "init"}});
      const useRegex = isSandboxRegex(args[0]) && !coercePattern;
      if (methodName === "split") return callSplit(string, args, budget, useRegex, parent, context,
        state === undefined ? undefined : state.split ??= {phase: "limit"});
      return callStringMethodBody(string, methodName, args, budget, parent, context);
    };
    if (typeof value === "string") return apply(value);
    if (state?.value !== undefined) return apply(state.value);
    if (state === undefined) return Promise.resolve(sandboxString(value, budget, context)).then(apply);
    return Promise.resolve(value !== null && typeof value === "object"
      ? objectToPrimitive(value, budget, context, new Set(), "string", false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : value).then(primitive => {
      if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
      state.value = String(primitive); delete state.conversion; state.phase = "value-admit";
      return apply(state.value);
    });
  };
  const pattern = args[0];
  if (symbol !== undefined && types.isRegExp(pattern))
    throw new TypeError(`String#${methodName} does not accept unbranded host RegExp values.`);
  if (state?.phase === "fallback" || state?.phase === "value-admit") return fallback(state.coercePattern);
  if (symbol === undefined || pattern === null || (typeof pattern !== "object" && typeof pattern !== "function")) return fallback();
  const readProperty = (key: PropertyKey) => {
    const result = context?.getProperty !== undefined ? context.getProperty(pattern, key, context.sourceReference, state!.property)
      : key === "flags" && isSandboxRegex(pattern) && getSandboxPropertyDescriptor(pattern, key, budget) === undefined
        ? getRegexMember(pattern, key, budget, context) : getSandboxDataProperty(pattern, key, budget);
    const finish = (value: SandboxValue) => {state!.property = {phase: "init"}; return value;};
    return result instanceof Promise ? result.then(finish) : finish(result);
  };
  const dispatch = () => {
    state!.overriddenRegex ??= isSandboxRegex(pattern) && getSandboxPropertyDescriptor(pattern, symbol, budget) !== undefined;
    const applyHook = (hook: SandboxValue) => {
      if (hook === null || hook === undefined) return fallback(state!.overriddenRegex ||
        (context?.getProperty !== undefined && (!isSandboxRegex(pattern) || hasExplicitSandboxPrototype(pattern))));
      if (!isSandboxClosure(hook)) throw new TypeError(`String#${methodName} symbol hook must be callable.`);
      state!.hook = hook; state!.phase = "call";
      return invokeBuiltinClosure(hook, symbol === Symbol.split ? [value, args[1]] : [value], budget, context, pattern);
    };
    if (state!.phase === "call") return applyHook(state!.hook);
    state!.phase = "hook";
    const hook = readProperty(symbol);
    return hook instanceof Promise ? hook.then(applyHook) : applyHook(hook);
  };
  if (methodName === "matchAll" && ["match", "flags", "flags-string", "flags-admit"].includes(state!.phase)) {
    const checkFlags = (flags: SandboxValue) => {
      const checkText = (text: string) => {
        state!.raw = text; delete state!.conversion; state!.phase = "flags-admit";
        try {budget.allocateString(text);}
        catch (error) {
          if (isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
          throw error;
        }
        if (!text.includes("g")) throw new TypeError(`String#${methodName} requires a global regex.`);
        delete state!.raw; delete state!.conversion; state!.phase = "hook";
        return dispatch();
      };
      if (state!.phase === "flags-admit") return checkText(state!.raw as string);
      state!.raw = flags; state!.phase = "flags-string";
      const convert = (primitive: SandboxValue) => {
        if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
        return checkText(String(primitive));
      };
      const primitive = flags !== null && typeof flags === "object"
        ? objectToPrimitive(flags, budget, context, new Set(), "string", false,
          state!.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : flags;
      return primitive instanceof Promise ? primitive.then(convert) : convert(primitive);
    };
    const checkMatch = (match: SandboxValue) => {
      if (!(match === undefined ? isSandboxRegex(pattern) : Boolean(match))) return dispatch();
      state!.phase = "flags";
      const flags = readProperty("flags");
      return flags instanceof Promise ? flags.then(checkFlags) : checkFlags(flags);
    };
    if (state!.phase === "flags-string" || state!.phase === "flags-admit") return checkFlags(state!.raw);
    if (state!.phase === "flags") return checkMatch(true);
    const match = readProperty(Symbol.match);
    return match instanceof Promise ? match.then(checkMatch) : checkMatch(match);
  }
  return dispatch();
}

function callStringIndexed(
  receiver: SandboxValue,
  method: "repeat" | "at" | "charAt" | "charCodeAt" | "codePointAt",
  args: readonly SandboxValue[],
  budget: Budget,
  context?: SandboxCallContext
): SandboxValue | Promise<SandboxValue> {
  const frame = context?.reflectionFrame?.operation === `String.${method}` ? context.reflectionFrame : undefined;
  const state = (frame?.state ?? (typeof receiver === "string" ? {phase: "number", text: receiver} : {phase: "receiver", value: receiver})) as {
    phase: "receiver" | "string" | "number" | "apply" | "result";
    value?: SandboxValue; text?: string; number?: number; result?: string | number;
    conversion?: PrimitiveConversionState;
  };
  if (frame !== undefined) frame.state = state as unknown as SandboxValue;
  const release = retainValues(budget, () => [receiver, ...args, state as unknown as SandboxValue]);
  try {
    const result = advance();
    if (result instanceof Promise) return result.finally(release);
    release();
    return result;
  } catch (error) {release(); throw error;}

  function advance(): SandboxValue | Promise<SandboxValue> {
    if (state.phase === "receiver") {
      if (state.value !== null && typeof state.value === "object") return objectToPrimitive(
        state.value, budget, context, new Set(), "string", false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}).then(value => {
          state.value = value;
          delete state.conversion;
          state.phase = "string";
          return advance();
        });
      delete state.conversion;
      state.phase = "string";
    }
    if (state.phase === "string") {
      try {state.text = sandboxString(state.value, budget, context) as string;}
      catch (error) {
        if (frame?.state === state && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
        throw error;
      }
      delete state.value;
      state.phase = "number";
    }
    if (state.phase === "number") {
      const number = sandboxNumber(args[0], budget, context, false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
      if (typeof number !== "number") return number.then(value => {
        state.number = value;
        delete state.conversion;
        state.phase = "apply";
        return advance();
      });
      state.number = number;
      delete state.conversion;
      state.phase = "apply";
    }
    if (state.phase === "apply") {
      state.result = state.text![method](state.number!);
      state.phase = "result";
    }
    try {return typeof state.result === "string" ? budget.allocateString(state.result) : state.result;}
    catch (error) {
      if (frame?.state === state && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
      throw error;
    }
  }
}

function callStringMethodBody(
  value: string,
  methodName: StringMethodName,
  args: readonly SandboxValue[],
  budget: Budget,
  parent?: CompileScope,
  context?: SandboxCallContext
): SandboxValue | Promise<SandboxValue> {




  const regex = args[0];
  if (methodName === "search" && isSandboxRegex(regex) &&
      hasRegexPropertyOverride(regex, ["exec"], budget))
    return regexSearch(regex, value, budget, context);
  if (methodName === "match" && isSandboxRegex(regex) &&
      hasRegexPropertyOverride(regex, ["exec", "flags", ...Object.keys(regexFlagProperties)], budget))
    return regexMatch(value, regex, budget, context);
  if (isSandboxRegex(regex) && (methodName === "matchAll" ||
      (methodName === "match" && !regex.flags.includes("g") &&
       regex.lastIndex !== null && typeof regex.lastIndex === "object"))) {
    return callStringRegexCursor(value, methodName, regex, budget, parent, context);
  }

  if ((methodName === "match" || methodName === "matchAll" || methodName === "search") && !isSandboxRegex(args[0])) {
    return callStringPattern(value, methodName, args[0], budget, parent, context);
  }

  const operation = budget.acquireCompileOwner(false, parent?.owner);
  const compilation = new CompileScope(operation.owner);
  try {
    if (methodName === "match" || methodName === "matchAll" || methodName === "search") {
      return callMatchLikeMethod(value, methodName, args, compilation);
    }


  } finally {
    compilation.dispose();
    operation.release();
  }
}

function callNormalize(
  receiver: SandboxValue,
  args: readonly SandboxValue[],
  budget: Budget,
  context?: SandboxCallContext
): string | Promise<string> {
  const frame = context?.reflectionFrame?.operation === "String.normalize" ? context.reflectionFrame : undefined;
  const state = (frame?.state ?? (typeof receiver !== "string" ? {phase: "receiver", value: receiver}
    : args[0] === undefined || typeof args[0] === "string" ? {phase: "apply", text: receiver, form: args[0]}
    : {phase: "form", text: receiver, value: args[0]})) as {
    phase: "receiver" | "receiver-string" | "form" | "form-string" | "apply" | "result";
    value?: SandboxValue; text?: string; form?: string; result?: string; conversion?: PrimitiveConversionState;
  };
  if (frame !== undefined) frame.state = state as unknown as SandboxValue;
  const release = retainValues(budget, () => [receiver, ...args, state as unknown as SandboxValue]);
  try {
    const result = advance();
    if (typeof result !== "string") return result.finally(release);
    release();
    return result;
  } catch (error) {release(); throw error;}

  function advance(): string | Promise<string> {
    for (;;) {
      if (state.phase === "receiver" || state.phase === "form") {
        if (state.value !== null && typeof state.value === "object") return objectToPrimitive(
          state.value, budget, context, new Set(), "string", false,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}).then(value => {
            state.value = value;
            delete state.conversion;
            state.phase = state.phase === "receiver" ? "receiver-string" : "form-string";
            return advance();
          });
        state.phase = state.phase === "receiver" ? "receiver-string" : "form-string";
      }
      if (state.phase === "receiver-string" || state.phase === "form-string") {
        let text: string;
        try {text = sandboxString(state.value, budget, context) as string;}
        catch (error) {
          if (frame?.state === state && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
          throw error;
        }
        delete state.value;
        if (state.phase === "receiver-string") {
          state.text = text;
          if (args[0] !== undefined && typeof args[0] !== "string") {state.value = args[0]; state.phase = "form"; continue;}
          state.form = args[0];
        } else state.form = text;
        state.phase = "apply";
      }
      if (state.phase === "apply") {
        state.result = state.text!.normalize(state.form);
        state.phase = "result";
      }
      try {return budget.allocateString(state.result!);}
      catch (error) {
        if (frame?.state === state && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
        throw error;
      }
    }
  }
}

function callConcat(
  receiver: SandboxValue,
  args: readonly SandboxValue[],
  budget: Budget,
  context?: SandboxCallContext
): string | Promise<string> {
  const frame = context?.reflectionFrame?.operation === "String.concat" ? context.reflectionFrame : undefined;
  const state = (frame?.state ?? {phase: "step", index: 0, result: ""}) as {
    phase: "step" | "primitive" | "string" | "append";
    index: number; result: string; value?: SandboxValue; part?: string; conversion?: PrimitiveConversionState;
  };
  if (frame !== undefined) frame.state = state as unknown as SandboxValue;
  const release = retainValues(budget, () => [receiver, ...args, state as unknown as SandboxValue]);
  try {
    const result = advance();
    if (typeof result !== "string") return result.finally(release);
    release();
    return result;
  } catch (error) {release(); throw error;}

  function advance(): string | Promise<string> {
    while (state.index <= args.length) {
      if (state.phase === "step") {
        budget.visitNode();
        state.value = state.index === 0 ? receiver : args[state.index - 1];
        state.phase = "primitive";
      }
      if (state.phase === "primitive") {
        if (state.value !== null && typeof state.value === "object") return objectToPrimitive(
          state.value, budget, context, new Set(), "string", false,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}).then(value => {
            state.value = value;
            delete state.conversion;
            state.phase = "string";
            return advance();
          });
        delete state.conversion;
        state.phase = "string";
      }
      if (state.phase === "string") {
        try {
          const part = sandboxString(state.value, budget, context);
          if (typeof part !== "string") return part.then(text => {
            state.part = text; delete state.value; state.phase = "append"; return advance();
          });
          state.part = part;
        }
        catch (error) {
          if (frame?.state === state && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
          throw error;
        }
        delete state.value;
        state.phase = "append";
      }
      try {budget.allocateStringLength(state.result.length + state.part!.length);}
      catch (error) {
        if (frame?.state === state && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
        throw error;
      }
      state.result += state.part!;
      delete state.part;
      state.index++;
      state.phase = "step";
    }
    return state.result;
  }
}

type StringReplacementState = {
  phase: "init" | "match" | "flags" | "flags-string" | "flags-admit" | "hook" | "hook-call" | "value" | "value-admit" | "search" | "search-admit" | "replacement" | "replacement-admit" | "replace" | "callback" | "result" | "result-admit" | "append" | "output-admit" | "finish";
  property: PropertyOperationState; conversion?: PrimitiveConversionState;
  field?: SandboxValue; hook?: SandboxValue; value?: string; search?: string | SandboxRegex;
  replacement?: string | SandboxClosure; useRegex?: boolean;
  offset?: number; copiedThrough?: number; output?: string; regex?: RegexReplacementState;
  literal?: LiteralReplacementState;
};

type LiteralReplacementState = {
  offset: number; count: number; positions: number; index: number;
  literal: number; matches: number; prefixes: number; suffixes: number; length?: number;
};

function callReplaceLikeMethod(
  value: SandboxValue,
  methodName: "replace" | "replaceAll",
  args: readonly SandboxValue[],
  budget: Budget,
  callClosure: (closure: SandboxClosure, args: readonly SandboxValue[]) => Promise<SandboxValue>,
  context?: SandboxCallContext
): SandboxValue | Promise<SandboxValue> {
  const search = args[0], replacement = args[1];
  if (types.isRegExp(search)) throw new TypeError(`String#${methodName} does not accept unbranded host RegExp values.`);
  if (methodName === "replaceAll" && context?.getProperty === undefined && isSandboxRegex(search)
      && getSandboxPropertyDescriptor(search, Symbol.match, budget) === undefined
      && getSandboxPropertyDescriptor(search, "flags", budget) === undefined && !search.flags.includes("g"))
    throw new TypeError("String#replaceAll requires a global regex.");
  if (typeof value === "string" && typeof search === "string" && typeof replacement === "string") {
    const state = context?.reflectionFrame?.state as unknown as StringReplacementState | undefined
      ?? {phase: "init", property: {phase: "init"}};
    if (context?.reflectionFrame !== undefined) context.reflectionFrame.state = state as unknown as SandboxValue;
    const all = methodName === "replaceAll";
    const progress = state.literal ??= {offset: search === "" ? -1 : value.indexOf(search),
      count: search === "" ? all ? value.length + 1 : 1 : 0,
      positions: search === "" && all ? value.length * (value.length + 1) / 2 : 0,
      index: 0, literal: 0, matches: 0, prefixes: 0, suffixes: 0};
    const length = literalReplacementLength(value, search, replacement, all, budget, progress);
    budget.visitNode();
    const release = budget.reserveString(length);
    try {
      const result = methodName === "replace" ? value.replace(search, replacement) : value.replaceAll(search, replacement);
      return budget.allocateString(result);
    } finally { release(); }
  }
  return (async () => {
  const state = context?.reflectionFrame?.state as unknown as StringReplacementState | undefined
    ?? {phase: "init", property: {phase: "init"}};
  if (context?.reflectionFrame !== undefined) context.reflectionFrame.state = state as unknown as SandboxValue;
  const read = (key: PropertyKey) => context?.getProperty !== undefined
    ? context.getProperty(search, key, context.sourceReference, state.property)
    : key === "flags" && isSandboxRegex(search) && getSandboxPropertyDescriptor(search, key, budget) === undefined
      ? getRegexMember(search, key, budget, context) : getSandboxDataProperty(search, key, budget);
  const string = async (input: SandboxValue) => {
    const primitive = input !== null && typeof input === "object"
      ? await objectToPrimitive(input, budget, context, new Set(), "string", false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : input;
    if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
    return String(primitive);
  };
  const release = retainValues(budget, () => [value, search, replacement, state as unknown as SandboxValue]);
  try {
    if (state.phase === "init") {
      state.useRegex = isSandboxRegex(search);
      state.phase = search !== null && (typeof search === "object" || typeof search === "function")
        ? methodName === "replaceAll" ? "match" : "hook" : "value";
    }
    if (state.phase === "match") {
      const match = await read(Symbol.match);
      state.property = {phase: "init"};
      state.phase = (match === undefined ? isSandboxRegex(search) : Boolean(match)) ? "flags" : "hook";
    }
    if (state.phase === "flags") {
      state.field = await read("flags"); state.property = {phase: "init"}; state.phase = "flags-string";
    }
    if (state.phase === "flags-string") {
      state.field = await string(state.field); delete state.conversion; state.phase = "flags-admit";
    }
    if (state.phase === "flags-admit") {
      const flags = budget.allocateString(state.field as string);
      if (!flags.includes("g")) throw new TypeError("String#replaceAll requires a global regex.");
      delete state.field; delete state.conversion; state.phase = "hook";
    }
    if (state.phase === "hook") {
      state.hook = await read(Symbol.replace); state.property = {phase: "init"};
      if (state.hook === null || state.hook === undefined) {
        state.useRegex = isSandboxRegex(search) && getSandboxPropertyDescriptor(search, Symbol.replace, budget) === undefined
          && !(context?.getProperty !== undefined && hasExplicitSandboxPrototype(search));
        state.phase = "value";
      } else {
        if (!isSandboxClosure(state.hook)) throw new TypeError(`String#${methodName} symbol hook must be callable.`);
        state.phase = "hook-call";
      }
    }
    if (state.phase === "hook-call") {
      release();
      return await invokeBuiltinClosure(state.hook as SandboxClosure, [value, replacement], budget, context, search);
    }
    if (state.phase === "value") {
      state.value = await string(value); delete state.conversion; state.phase = "value-admit";
    }
    if (state.phase === "value-admit") {budget.allocateString(state.value!); state.phase = "search";}
    if (state.phase === "search") {
      state.search = state.useRegex ? search as SandboxRegex : await string(search);
      delete state.conversion; state.phase = state.useRegex ? "replacement" : "search-admit";
    }
    if (state.phase === "search-admit") {budget.allocateString(state.search as string); state.phase = "replacement";}
    if (state.phase === "replacement") {
      state.replacement = isSandboxClosure(replacement) ? replacement : await string(replacement);
      delete state.conversion; state.phase = typeof state.replacement === "string" ? "replacement-admit" : "replace";
    }
    if (state.phase === "replacement-admit") {budget.allocateString(state.replacement as string); state.phase = "replace";}
    if (isSandboxRegex(state.search)) {
      release();
      return await regexReplace(state.value!, state.search, state.replacement!, budget, callClosure, context,
        state.regex ??= {phase: "input", property: {phase: "init"}, matches: [], captures: [], index: 0, copiedThrough: 0, output: ""});
    }
    if (typeof state.replacement === "string")
      return callReplaceLikeMethod(state.value!, methodName, [state.search!, state.replacement], budget, callClosure, context);
    if (state.phase === "replace") {
      state.offset = state.value!.indexOf(state.search!); state.copiedThrough = 0; state.output = ""; state.phase = "callback";
    }
    while (state.offset! !== -1) {
      if (state.phase === "callback") {
        state.field = await callClosure(state.replacement!, [state.search!, state.offset!, state.value!]); state.phase = "result";
      }
      if (state.phase === "result") {
        state.field = await string(state.field); delete state.conversion; state.phase = "result-admit";
      }
      if (state.phase === "result-admit") {budget.allocateString(state.field as string); state.phase = "append";}
      if (state.phase === "append") {
        state.output += state.value!.slice(state.copiedThrough, state.offset) + (state.field as string); state.phase = "output-admit";
      }
      budget.allocateString(state.output!);
      state.copiedThrough = state.offset! + state.search!.length;
      const next = state.offset! + Math.max(1, state.search!.length);
      state.offset = methodName === "replace" || next > state.value!.length ? -1 : state.value!.indexOf(state.search!, next);
      delete state.field; delete state.conversion; state.phase = "callback";
    }
    if (state.phase !== "finish") {state.output += state.value!.slice(state.copiedThrough); state.phase = "finish";}
    return budget.allocateString(state.output!);
  } catch (error) {
    if (["flags-admit", "value-admit", "search-admit", "replacement-admit", "result-admit", "output-admit", "finish"].includes(state.phase) &&
      isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
    throw error;
  } finally { release(); }
  })();
}

function literalReplacementLength(
  value: string,
  search: string,
  replacement: string,
  all: boolean,
  budget: Budget,
  state: LiteralReplacementState
): number {
  if (state.length !== undefined) return state.length;
  while (state.offset !== -1) {
    budget.visitNode();
    state.count++;
    state.positions += state.offset;
    state.offset = all ? value.indexOf(search, state.offset + search.length) : -1;
  }
  if (state.count === 0) return state.length = value.length;

  // Literal searches have no captures: only these four substitution tokens expand.
  for (; state.index < replacement.length; state.index++) {
    budget.visitNode();
    if (replacement[state.index] === "$") {
      const token = replacement[state.index + 1];
      if (token === "$" || token === "&" || token === "`" || token === "'") {
        if (token === "$") state.literal++;
        else if (token === "&") state.matches++;
        else if (token === "`") state.prefixes++;
        else state.suffixes++;
        state.index++;
        continue;
      }
    }
    state.literal++;
  }
  return state.length = value.length - state.count * search.length
    + state.count * (state.literal + state.matches * search.length)
    + state.prefixes * state.positions
    + state.suffixes * (state.count * (value.length - search.length) - state.positions);
}

type FastRegexReplacementState = {
  phase: "init" | "cursor" | "matches" | "callback" | "result" | "result-admit" | "append" | "output-admit" | "finish"; cursor?: SandboxValue; global?: boolean;
  matches?: RegexMatch[]; collection?: RegexCollectionState; substitution?: SubstitutionState; index: number; copiedThrough: number; output: string;
  field?: SandboxValue; conversion?: PrimitiveConversionState; text?: string;
};

async function replaceRegex(
  value: string,
  regex: SandboxRegex,
  replacement: string | SandboxClosure,
  budget: Budget,
  callClosure: (closure: SandboxClosure, args: readonly SandboxValue[]) => Promise<SandboxValue>,
  context: SandboxCallContext | undefined,
  state: FastRegexReplacementState
): Promise<string> {
  const release = retainValues(budget, () => [value, regex, state.cursor, replacement, state.output, state.text, state.matches, state.collection, state.substitution, state.field, state.conversion?.hook]);
  try {
    if (state.phase === "init") {
      state.global = regex.flags.includes("g");
      if (state.global) regex.lastIndex = 0;
      state.cursor = regex.lastIndex; state.phase = "cursor";
    }
    if (state.phase === "cursor") {
      const lastIndex = await sandboxNumber(state.cursor, budget, context, false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
      delete state.conversion; delete state.cursor;
      state.collection = {matches: [], lastIndex}; state.phase = "matches";
    }
    if (state.phase === "matches") {
      state.matches = collectRegexMatches(regex, value, state.global!, budget, state.collection);
      delete state.collection; state.phase = "callback";
    }
    for (; state.index < state.matches!.length; state.index++) {
      const match = state.matches![state.index];
      if (typeof replacement === "string") {
        if (state.phase === "callback") {
          state.text = await expandReplacement(replacement, match.text, match.captures, value, match.index, budget, context, undefined,
            state.substitution ??= {phase: "scan", index: 0, output: "", property: {phase: "init"}});
          state.phase = "append";
        }
      } else {
        if (state.phase === "callback") {
          state.field = await callClosure(replacement, [match.text, ...match.captures, match.index, value]); state.phase = "result";
        }
        if (state.phase === "result") {
          const field = state.field;
          const primitive = field !== null && typeof field === "object"
            ? await objectToPrimitive(field, budget, context, new Set(), "string", false,
              state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : field;
          if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
          state.text = String(primitive); delete state.conversion; delete state.field; state.phase = "result-admit";
        }
        if (state.phase === "result-admit") {budget.allocateString(state.text!); state.phase = "append";}
      }
      if (state.phase === "append") {
        state.output += value.slice(state.copiedThrough, match.index) + state.text!; state.phase = "output-admit";
      }
      budget.allocateString(state.output);
      state.copiedThrough = match.index + match.text.length; delete state.substitution; delete state.text; state.phase = "callback";
    }
    if (state.phase !== "finish") {state.output += value.slice(state.copiedThrough); state.phase = "finish";}
    return budget.allocateString(state.output);
  } catch (error) {
    if (["result-admit", "output-admit", "finish"].includes(state.phase) && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
    throw error;
  } finally { release(); }
}

function readReplacementProperty(target: SandboxValue, key: string, budget: Budget, context?: SandboxCallContext, progress?: PropertyOperationState): SandboxValue | Promise<SandboxValue> {
  if (context?.getProperty !== undefined) return context.getProperty(target, key, context.sourceReference, progress);
  const descriptor = getSandboxPropertyDescriptor(target, key, budget);
  if (descriptor !== undefined) return readPropertyDescriptor(descriptor, target, context);
  return isSandboxRegex(target) ? getRegexMember(target, key, budget, context) : undefined;
}

type RegexReplacementState = {
  phase: "input" | "input-admit" | "replacement" | "replacement-admit" | "dispatch" | "fast" | "flags" | "flags-string" | "flags-admit" | "reset" | "exec" | "collect" | "empty" | "empty-string" | "empty-admit" | "lastIndex" | "lastIndex-number" | "advance" | "count" | "count-number" | "match" | "match-string" | "match-admit" | "position" | "position-number" | "captures-admit" | "captures" | "capture-string" | "capture-admit" | "groups" | "replace" | "callback-admit" | "callback" | "result" | "result-admit" | "append" | "output-admit" | "finish";
  property: PropertyOperationState; conversion?: PrimitiveConversionState; exec?: RegexExecState;
  value?: string; replacement?: string | SandboxClosure; fast?: FastRegexReplacementState;
  global?: boolean; unicode?: boolean; matches: SandboxValue[]; current?: SandboxValue; field?: SandboxValue;
  matched?: string; count?: number; position?: number; captures: (string | undefined)[]; groups?: SandboxValue;
  index: number; copiedThrough: number; output: string; text?: string; substitution?: SubstitutionState;
};

export async function regexReplace(
  input: SandboxValue,
  regex: SandboxValue,
  replacementInput: SandboxValue,
  budget: Budget,
  callClosure: (closure: SandboxClosure, args: readonly SandboxValue[]) => Promise<SandboxValue>,
  context?: SandboxCallContext,
  progress?: RegexReplacementState
): Promise<string> {
  if (regex === null || typeof regex !== "object") throw new TypeError("RegExp replace requires an object receiver.");
  const frame = context?.reflectionFrame?.operation === "RegExp.replace" ? context.reflectionFrame : undefined;
  const state: RegexReplacementState = progress ?? frame?.state as unknown as RegexReplacementState | undefined
    ?? {phase: "input", property: {phase: "init"}, matches: [], captures: [], index: 0, copiedThrough: 0, output: ""};
  if (frame !== undefined && progress === undefined) frame.state = state as unknown as SandboxValue;
  const release = retainValues(budget, () => [state.phase === "input" ? input : undefined, state.value, regex,
    state.phase === "input" || state.phase === "input-admit" || state.phase === "replacement" ? replacementInput : undefined, state.replacement,
    state.matches, state.current, state.field, state.groups, state.matched, state.captures, state.output, state.text, state.conversion?.hook]);
  const read = async (target: SandboxValue, key: string) => {
    const value = await readReplacementProperty(target, key, budget, context, state.property);
    state.property = {phase: "init"}; return value;
  };
  const string = async (value: SandboxValue) => {
    const primitive = value !== null && typeof value === "object"
      ? await objectToPrimitive(value, budget, context, new Set(), "string", false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : value;
    if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
    return String(primitive);
  };
  const number = (value: SandboxValue) => sandboxNumber(value, budget, context, false,
    state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
  try {
    if (state.phase === "input") {
      const primitive = input !== null && typeof input === "object"
        ? await objectToPrimitive(input, budget, context, new Set(), "string", false,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : input;
      if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
      state.value = String(primitive); delete state.conversion; state.phase = "input-admit";
    }
    if (state.phase === "input-admit") {budget.allocateString(state.value!); state.phase = "replacement";}
    if (state.phase === "replacement") {
      if (isSandboxClosure(replacementInput)) {state.replacement = replacementInput; state.phase = "dispatch";}
      else {
        const primitive = replacementInput !== null && typeof replacementInput === "object"
          ? await objectToPrimitive(replacementInput, budget, context, new Set(), "string", false,
            state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : replacementInput;
        if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
        state.replacement = String(primitive); delete state.conversion; state.phase = "replacement-admit";
      }
    }
    if (state.phase === "replacement-admit") {budget.allocateString(state.replacement as string); state.phase = "dispatch";}
    const value = state.value!, replacement = state.replacement!;
    if (state.phase === "dispatch") {
      state.phase = isSandboxRegex(regex) && getSandboxRegexPattern(regex).groups === undefined
        && !hasRegexPropertyOverride(regex, ["exec", "flags", ...Object.keys(regexFlagProperties)], budget) ? "fast" : "flags";
    }
    if (state.phase === "fast") {
      release();
      return await replaceRegex(value, regex as SandboxRegex, replacement, budget, callClosure, context,
        state.fast ??= {phase: "init", index: 0, copiedThrough: 0, output: ""});
    }
    if (state.phase === "flags") {state.field = await read(regex, "flags"); state.phase = "flags-string";}
    if (state.phase === "flags-string") {
      const value = state.field;
      const primitive = value !== null && typeof value === "object"
        ? await objectToPrimitive(value, budget, context, new Set(), "string", false,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : value;
      if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
      state.field = String(primitive); delete state.conversion; state.phase = "flags-admit";
    }
    if (state.phase === "flags-admit") {
      const flags = budget.allocateString(state.field as string); state.global = flags.includes("g"); state.unicode = flags.includes("u") || flags.includes("v");
      delete state.field; delete state.conversion; state.phase = "reset";
    }
    if (state.phase === "reset") {
      if (state.global) await setSandboxProperty(regex, "lastIndex", 0, budget, true, context, true, state.property);
      state.property = {phase: "init"}; state.phase = "exec";
    }
    while (["exec", "collect", "empty", "empty-string", "empty-admit", "lastIndex", "lastIndex-number", "advance"].includes(state.phase)) {
      if (state.phase === "exec") {
        if (state.exec === undefined) budget.visitNode();
        state.current = await regexExec(regex, value, budget, context, state.exec ??= {phase: "read", property: {phase: "init"}});
        delete state.exec;
        if (state.current === null) {state.phase = "count"; break;}
        state.phase = "collect";
      }
      if (state.phase === "collect") {
        budget.allocateArrayLength(state.matches.length + 1); state.matches.push(state.current);
        state.phase = state.global ? "empty" : "count";
        if (!state.global) break;
      }
      if (state.phase === "empty") {state.field = await read(state.current, "0"); state.phase = "empty-string";}
      if (state.phase === "empty-string") {
        state.field = await string(state.field); delete state.conversion; state.phase = "empty-admit";
      }
      if (state.phase === "empty-admit") {
        const match = budget.allocateString(state.field as string); delete state.field;
        state.phase = match.length === 0 ? "lastIndex" : "exec";
      }
      if (state.phase === "lastIndex") {state.field = await read(regex, "lastIndex"); state.phase = "lastIndex-number";}
      if (state.phase === "lastIndex-number") {
        const index = normalizeLastIndex(await number(state.field));
        state.position = advanceStringIndex(value, index, state.unicode!);
        delete state.field; delete state.conversion; state.phase = "advance";
      }
      if (state.phase === "advance") {
        await setSandboxProperty(regex, "lastIndex", state.position!, budget, true, context, true, state.property);
        state.property = {phase: "init"}; state.phase = "exec";
      }
    }
    for (; state.index < state.matches.length; state.index++) {
      state.current = state.matches[state.index];
      if (state.phase === "count") {state.field = await read(state.current, "length"); state.phase = "count-number";}
      if (state.phase === "count-number") {
        state.count = Math.max(normalizeLastIndex(await number(state.field)) - 1, 0);
        delete state.field; delete state.conversion; state.phase = "match";
      }
      if (state.phase === "match") {state.field = await read(state.current, "0"); state.phase = "match-string";}
      if (state.phase === "match-string") {
        state.matched = await string(state.field); delete state.field; delete state.conversion; state.phase = "match-admit";
      }
      if (state.phase === "match-admit") {budget.allocateString(state.matched!); state.phase = "position";}
      if (state.phase === "position") {state.field = await read(state.current, "index"); state.phase = "position-number";}
      if (state.phase === "position-number") {
        const index = await number(state.field); state.position = Math.min(Math.max(Number.isNaN(index) ? 0 : Math.trunc(index), 0), value.length);
        delete state.field; delete state.conversion; state.phase = "captures-admit";
      }
      if (state.phase === "captures-admit") {budget.allocateArrayLength(state.count!); state.phase = "captures";}
      while (state.captures.length < state.count!) {
        if (state.phase === "captures") {
          budget.visitNode(); state.field = await read(state.current, String(state.captures.length + 1)); state.phase = "capture-string";
        }
        if (state.phase === "capture-string") {
          if (state.field !== undefined) state.field = await string(state.field);
          delete state.conversion; state.phase = "capture-admit";
        }
        if (state.field !== undefined) budget.allocateString(state.field as string);
        state.captures.push(state.field as string | undefined);
        delete state.field; delete state.conversion; state.phase = "captures";
      }
      if (state.phase === "captures") state.phase = "groups";
      if (state.phase === "groups") {state.groups = await read(state.current, "groups"); state.phase = "replace";}
      if (state.phase === "replace") {
        if (typeof replacement === "string") {
          if (state.groups === null) throw new TypeError("Replacement groups cannot be null.");
          if (state.groups !== undefined && typeof state.groups !== "object") {
            state.groups = createSandboxBox(state.groups); budget.chargeDataUsage(measureSandboxData([state.groups]));
          }
          state.phase = "append";
        } else state.phase = "callback-admit";
      }
      if (state.phase === "callback-admit") {
        budget.allocateArrayLength(state.captures.length + 3 + (state.groups === undefined ? 0 : 1));
        state.phase = "callback";
      }
      if (state.phase === "callback") {
        const args: SandboxValue[] = [state.matched!, ...state.captures, state.position!, value];
        if (state.groups !== undefined) args.push(state.groups);
        state.field = await callClosure(replacement as SandboxClosure, args); state.phase = "result";
      }
      if (state.phase === "result") {
        const field = state.field;
        const primitive = field !== null && typeof field === "object"
          ? await objectToPrimitive(field, budget, context, new Set(), "string", false,
            state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : field;
        if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
        state.text = String(primitive); delete state.field; delete state.conversion; state.phase = "result-admit";
      }
      if (state.phase === "result-admit") {budget.allocateString(state.text!); state.phase = "append";}
      if (state.phase === "append") {
        if (typeof replacement === "string") state.text = await expandReplacement(replacement, state.matched!, state.captures, value, state.position!, budget, context, state.groups,
          state.substitution ??= {phase: "scan", index: 0, output: "", property: {phase: "init"}});
        if (state.position! >= state.copiedThrough) {
          state.output += value.slice(state.copiedThrough, state.position) + state.text!; state.phase = "output-admit";
        }
      }
      if (state.phase === "output-admit") {
        budget.allocateString(state.output); state.copiedThrough = state.position! + state.matched!.length;
      }
      delete state.matched; state.captures = []; delete state.groups; delete state.text; delete state.substitution; state.phase = "count";
    }
    if (state.phase !== "finish") {state.output += value.slice(state.copiedThrough); state.phase = "finish";}
    return budget.allocateString(state.output);
  } catch (error) {
    if (isFatalSandboxError(error) && (
      ["input-admit", "flags-admit", "replacement-admit", "empty-admit", "match-admit", "capture-admit", "result-admit", "output-admit", "finish"].includes(state.phase) && error.budget === "stringLength" ||
      ["collect", "captures-admit", "callback-admit"].includes(state.phase) && error.budget === "arrayLength"
    )) resumableBudgetErrors.add(error);
    throw error;
  } finally { release(); }
}

type SubstitutionState = {
  phase: "scan" | "get" | "string" | "string-admit"; index: number; output: string;
  property: PropertyOperationState; conversion?: PrimitiveConversionState; field?: SandboxValue;
};

async function expandReplacement(
  replacement: string,
  match: string,
  captures: (string | undefined)[],
  input: string,
  matchIndex: number,
  budget: Budget,
  context?: SandboxCallContext,
  groups?: SandboxValue,
  state: SubstitutionState = {phase: "scan", index: 0, output: "", property: {phase: "init"}}
): Promise<string> {
  const release = retainValues(budget, () => [replacement, match, captures, input, groups, state.output, state.field, state.conversion?.hook]);
  try {
    for (; state.index < replacement.length; state.index += 1) {
      budget.visitNode();
      budget.allocateString(state.output);
      const character = replacement.charAt(state.index);
      if (character !== "$") {
        state.output += character;
        continue;
      }

      const token = replacement.charAt(state.index + 1);
      if (token === "$") {
        state.output += "$";
      } else if (token === "&") {
        state.output += match;
      } else if (token === "`") {
        state.output += input.slice(0, matchIndex);
      } else if (token === "'") {
        state.output += input.slice(matchIndex + match.length);
      } else if (token === "<" && groups !== undefined) {
        const end = replacement.indexOf(">", state.index + 2);
        if (end === -1) {
          state.output += "$";
          continue;
        }
        if (state.phase === "scan") state.phase = "get";
        if (state.phase === "get") {
          state.field = await readReplacementProperty(groups, replacement.slice(state.index + 2, end), budget, context, state.property);
          state.property = {phase: "init"}; state.phase = "string";
        }
        if (state.phase === "string") {
          if (state.field !== undefined) {
            const value = state.field;
            const primitive = value !== null && typeof value === "object"
              ? await objectToPrimitive(value, budget, context, new Set(), "string", false,
                state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : value;
            if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
            state.field = String(primitive);
          }
          delete state.conversion; state.phase = "string-admit";
        }
        if (state.field !== undefined) state.output += budget.allocateString(state.field as string);
        delete state.field; delete state.conversion; state.phase = "scan";
        state.index = end;
        continue;
      } else if (token >= "0" && token <= "9") {
        let captureIndex = Number(token);
        const nextDigit = replacement.charAt(state.index + 2);
        if (nextDigit >= "0" && nextDigit <= "9") {
          const twoDigitIndex = Number(token + nextDigit);
          if (twoDigitIndex > 0 && twoDigitIndex <= captures.length) {
            captureIndex = twoDigitIndex;
            state.index += 1;
          }
        }
        if (captureIndex === 0 || captureIndex > captures.length) {
          state.output += "$";
          continue;
        }
        state.output += captures[captureIndex - 1] ?? "";
      } else {
        state.output += "$";
        continue;
      }
      state.index += 1;
    }
    return budget.allocateString(state.output);
  } catch (error) {
    if (isFatalSandboxError(error) && error.budget === "stringLength" &&
      (state.phase === "scan" || state.phase === "string-admit")) resumableBudgetErrors.add(error);
    throw error;
  } finally {
    release();
  }
}

type StringSplitState = {
  phase: "limit" | "separator" | "separator-admit" | "split" | "array-admit" | "strings";
  limit?: number; separator?: string | SandboxRegex; conversion?: PrimitiveConversionState;
  count?: number; offset?: number; result?: SandboxValue[]; index?: number;
};

function callSplit(
  value: string,
  args: readonly SandboxValue[],
  budget: Budget,
  useRegex: boolean,
  parent?: CompileScope,
  context?: SandboxCallContext,
  state: StringSplitState = {phase: "limit"}
): SandboxValue[] | Promise<SandboxValue[]> {
  const pattern = args[0];
  const release = retainValues(budget, () => [value, ...args, state.separator, state.result, state.conversion?.hook]);
  const withLimit = (number: number): SandboxValue[] | Promise<SandboxValue[]> => {
    if (state.phase === "limit") {state.limit = number >>> 0; delete state.conversion; state.phase = "separator";}
    const split = () => {
      if (state.phase === "separator-admit") {
        try {budget.allocateString(state.separator as string);}
        catch (error) {
          if (isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
          throw error;
        }
        state.phase = "split";
      }
      const result = splitNormalized(value, state.separator, state.limit!, budget, state, parent);
      const prototype = getSandboxPrototype(result, budget);
      if (prototype !== null) setSandboxPrototype(result, prototype, budget);
      return result;
    };
    if (state.phase !== "separator") return split();
    if (useRegex || pattern === undefined) {state.separator = pattern as SandboxRegex | undefined; state.phase = "split"; return split();}
    const convert = (primitive: SandboxValue) => {
      if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
      state.separator = String(primitive); delete state.conversion; state.phase = "separator-admit";
      return split();
    };
    const primitive = pattern !== null && typeof pattern === "object"
      ? objectToPrimitive(pattern, budget, context, new Set(), "string", false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : pattern;
    return primitive instanceof Promise ? primitive.then(convert) : convert(primitive);
  };
  try {
    const limit = state.phase !== "limit" ? state.limit! : args[1] === undefined ? 2 ** 32 - 1 : sandboxNumber(args[1], budget, context, false,
      state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
    const result = limit instanceof Promise ? limit.then(withLimit) : withLimit(limit);
    if (result instanceof Promise) return result.finally(release);
    release();
    return result;
  } catch (error) {
    release();
    throw error;
  }
}

function splitNormalized(
  value: string,
  separator: string | SandboxRegex | undefined,
  limit: number,
  budget: Budget,
  state: StringSplitState,
  parent?: CompileScope
): SandboxValue[] {
  if (limit === 0) return [];
  if (isSandboxRegex(separator)) {
    const regex = separator;
    const operation = budget.acquireCompileOwner(false, parent?.owner);
    const compilation = new CompileScope(operation.owner);
    try {
      const splitter = createSandboxRegex(
        regex.source,
        regex.flags.includes("g") ? regex.flags : `${regex.flags}g`,
        0,
        compilation
      );
      const result: SandboxValue[] = [];
      let copiedThrough = 0;
      let endedWithZeroWidthMatch = false;
      while (result.length < limit) {
        const match = executeRegex(splitter, value, Number(splitter.lastIndex), budget);
        if (match === null) break;
        if (match.text.length === 0) splitter.lastIndex = advanceStringIndex(value, match.index, splitter.flags.includes("u") || splitter.flags.includes("v"));
        endedWithZeroWidthMatch = match.text.length === 0 && match.index === value.length;
        if (
          match.text.length === 0 &&
          (match.index === copiedThrough || match.index === value.length)
        )
          continue;
        budget.allocateArrayLength(result.length + 1);
        result.push(budget.allocateString(value.slice(copiedThrough, match.index)));
        for (const capture of match.captures) {
          if (result.length >= limit) break;
          budget.allocateArrayLength(result.length + 1);
          result.push(capture === undefined ? undefined : budget.allocateString(capture));
        }
        copiedThrough = match.index + match.text.length;
      }
      if (result.length < limit && (value.length > 0 || !endedWithZeroWidthMatch)) {
        budget.allocateArrayLength(result.length + 1);
        result.push(budget.allocateString(value.slice(copiedThrough)));
      }
      return result;
    } finally {
      compilation.dispose();
      operation.release();
    }
  }
  if (state.result === undefined) {
    const arrayLimit = budget.limits.arrayLength;
    if (arrayLimit !== undefined) {
      state.count ??= 1;
      if (separator === "") {
        state.count = Math.min(value.length, limit);
      } else if (separator !== undefined) {
        state.offset ??= 0;
        // Count only far enough to admit the guest limit or reject the host
        // limit. No parts array is created during this bounded preflight.
        while (state.count < limit && state.count <= arrayLimit) {
          const index = value.indexOf(separator, state.offset);
          if (index === -1) break;
          state.count++;
          state.offset = index + separator.length;
        }
      }
      try {budget.allocateArrayLength(state.count);}
      catch (error) {
        if (isFatalSandboxError(error) && error.budget === "arrayLength") resumableBudgetErrors.add(error);
        throw error;
      }
      // If checks are suspended, admission succeeds even beyond arrayLimit;
      // the native call must still honor the original guest limit.
    }
    const split = value.split;
    // Select the method before checking its dispatch path: a native getter may
    // install a Symbol.split hook. Hook results can have foreign aliases.
    const intrinsic = split === nativeStringSplit && (separator === undefined || (
        nativeSplitPrototype(nativeStringPrototype) === nativeObjectPrototype &&
        nativeSplitPrototype(nativeObjectPrototype) === null &&
        nativeSplitDescriptor(nativeStringPrototype, nativeSplitSymbol) === undefined &&
        nativeSplitDescriptor(nativeObjectPrototype, nativeSplitSymbol) === undefined
      ));
    const nativeResult = nativeSplitApply(split, value, [separator, limit]) as string[];
    // Establish private storage before budget or iterator callbacks can expose it.
    const result = intrinsic && runResources.getStore()?.nativeDataResults !== true ? createIntrinsicArray(nativeResult) as string[] : nativeResult;
    const nativeIteration = nativeSplitDescriptor(nativeSplitArrayPrototype, Symbol.iterator)?.value === nativeSplitArrayIterator &&
      nativeSplitDescriptor(nativeSplitIteratorPrototype, "next")?.value === nativeSplitIteratorNext &&
      nativeSplitPrototype(nativeSplitIteratorPrototype) === nativeSplitIteratorBase && nativeSplitPrototype(nativeSplitIteratorBase) === nativeObjectPrototype &&
      nativeSplitPrototype(nativeObjectPrototype) === null && nativeSplitDescriptor(nativeSplitIteratorPrototype, "return") === undefined &&
      nativeSplitDescriptor(nativeSplitIteratorBase, "return") === undefined && nativeSplitDescriptor(nativeObjectPrototype, "return") === undefined;
    if (!intrinsic || !nativeIteration) {
      // Foreign hooks and iterators keep their original identity and observations.
      budget.allocateArrayLength(result.length);
      for (const part of result) budget.allocateString(part);
      return result;
    }
    state.result = result; state.index = 0; state.phase = "array-admit";
    delete state.count; delete state.offset;
  }
  if (state.phase === "array-admit") {
    try {budget.allocateArrayLength(state.result.length);}
    catch (error) {
      if (isFatalSandboxError(error) && error.budget === "arrayLength") resumableBudgetErrors.add(error);
      throw error;
    }
    state.phase = "strings";
  }
  for (; state.index! < state.result.length; state.index!++) {
    try {budget.allocateString(state.result[state.index!] as string);}
    catch (error) {
      if (isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
      throw error;
    }
  }
  return state.result;
}

type CreatedPatternState = {
  phase: "source" | "source-admit" | "compile" | "hook" | "call"; property: PropertyOperationState; conversion?: PrimitiveConversionState;
  regex?: SandboxRegex; hook?: SandboxValue; source?: string; parser?: RegexParseState;
};

async function callStringPattern(
  value: string,
  methodName: "match" | "matchAll" | "search",
  pattern: SandboxValue,
  budget: Budget,
  parent: CompileScope | undefined,
  context: SandboxCallContext | undefined,
  state: CreatedPatternState = {phase: "source", property: {phase: "init"}}
): Promise<SandboxValue> {
  const operation = budget.acquireCompileOwner(false, parent?.owner);
  const compilation = new CompileScope(operation.owner);
  const retainedPattern = {};
  budget.setRetainedValues(retainedPattern, () => [value, pattern, state.regex, state.hook, state.source, state.parser, state.conversion?.hook]);
  try {
    if (state.phase === "source") {
      const primitive = pattern !== null && typeof pattern === "object"
        ? await objectToPrimitive(pattern, budget, context, new Set(), "string", false,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : pattern;
      if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
      state.source = pattern === undefined ? "" : String(primitive); delete state.conversion; state.phase = "source-admit";
    }
    if (state.phase === "source-admit") {
      budget.allocateString(state.source!);
      state.parser = createRegexParseState(); state.phase = "compile";
    }
    if (state.phase === "compile") {
      state.regex = createSandboxRegex(state.source!, methodName === "matchAll" ? "g" : "", 0, compilation, state.parser);
      delete state.source; delete state.parser; state.phase = "hook";
    }
    if (state.phase === "hook") {
      const symbol = methodName === "match" ? Symbol.match : methodName === "matchAll" ? Symbol.matchAll : Symbol.search;
      const descriptor = context?.getProperty === undefined ? getSandboxPropertyDescriptor(state.regex!, symbol, budget) : undefined;
      if (context?.getProperty === undefined && descriptor === undefined) {
        budget.setRetainedValues(retainedPattern, undefined);
        return callMatchLikeMethod(value, methodName, [state.regex!], compilation);
      }
      state.hook = await (context?.getProperty !== undefined
        ? context.getProperty(state.regex!, symbol, context.sourceReference, state.property) : readPropertyDescriptor(descriptor!, state.regex, context));
      if (!isSandboxClosure(state.hook)) throw new TypeError(`RegExp Symbol.${methodName} must be callable.`);
      state.phase = "call";
    }
    budget.setRetainedValues(retainedPattern, undefined);
    return await invokeBuiltinClosure(state.hook as SandboxClosure, [value], budget, context, state.regex);
  } catch (error) {
    if (state.phase === "source-admit" && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
    throw error;
  } finally {
    budget.setRetainedValues(retainedPattern, undefined);
    compilation.dispose();
    operation.release();
  }
}

type RegexMatchState = {
  phase: "input" | "input-admit" | "dispatch" | "fast" | "global" | "flags" | "flags-string" | "flags-admit" | "reset" | "exec" | "match" | "match-string" | "match-admit" | "collect" | "cursor" | "cursor-number" | "advance";
  property: PropertyOperationState; conversion?: PrimitiveConversionState; exec?: RegexExecState;
  value?: string; global?: boolean; unicode?: boolean; matches: SandboxValue[];
  result?: SandboxValue; field?: SandboxValue; position?: number; collection?: RegexCollectionState; fast?: NonNullable<RegexExecState["builtin"]>;
};

export async function regexMatch(
  input: SandboxValue,
  regex: SandboxValue,
  budget: Budget,
  context?: SandboxCallContext
): Promise<SandboxValue> {
  if (regex === null || typeof regex !== "object") throw new TypeError("RegExp match requires an object receiver.");
  const frame = context?.reflectionFrame?.operation === "RegExp.match" ? context.reflectionFrame : undefined;
  const state: RegexMatchState = frame?.state as unknown as RegexMatchState | undefined
    ?? {phase: "input", property: {phase: "init"}, matches: []};
  if (frame?.state === undefined) {
    const prototype = getSandboxPrototype(state.matches, budget);
    if (prototype !== null) setSandboxPrototype(state.matches, prototype, budget);
    if (frame !== undefined) frame.state = state as unknown as SandboxValue;
  }
  const release = retainValues(budget, () => [state.phase === "input" ? input : undefined,
    state.value, regex, state.matches, state.collection, state.result, state.field, state.conversion?.hook]);
  const read = async (target: SandboxValue, key: string) => {
    const value = await readReplacementProperty(target, key, budget, context, state.property);
    state.property = {phase: "init"}; return value;
  };
  try {
    if (state.phase === "input") {
      const primitive = input !== null && typeof input === "object"
        ? await objectToPrimitive(input, budget, context, new Set(), "string", false,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : input;
      if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
      state.value = String(primitive); delete state.conversion; state.phase = "input-admit";
    }
    if (state.phase === "input-admit") {budget.allocateString(state.value!); state.phase = "dispatch";}
    const value = state.value!;
    if (state.phase === "dispatch") {
      if (isSandboxRegex(regex) && !hasRegexPropertyOverride(regex, ["exec", "flags", ...Object.keys(regexFlagProperties)], budget)) {
        if (regex.flags.includes("g")) {
          regex.lastIndex = 0;
          state.collection = {matches: [], lastIndex: 0}; state.phase = "global";
        } else state.phase = "fast";
      } else state.phase = "flags";
    }
    if (state.phase === "global") {
      const matches = collectRegexMatches(regex as SandboxRegex, value, true, budget, state.collection);
      for (const match of matches) state.matches.push(match.text);
      return state.matches.length === 0 ? null : state.matches;
    }
    if (state.phase === "fast") {
      release();
      return await callRegexMethod(regex, "exec", [value], budget, context, state.fast ??= {phase: "exec"});
    }
    if (state.phase === "flags") {state.field = await read(regex, "flags"); state.phase = "flags-string";}
    if (state.phase === "flags-string") {
      const value = state.field;
      const primitive = value !== null && typeof value === "object"
        ? await objectToPrimitive(value, budget, context, new Set(), "string", false,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : value;
      if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
      state.field = String(primitive); delete state.conversion; state.phase = "flags-admit";
    }
    if (state.phase === "flags-admit") {
      const flags = budget.allocateString(state.field as string);
      state.global = flags.includes("g"); state.unicode = flags.includes("u") || flags.includes("v");
      delete state.field; delete state.conversion; state.phase = "reset";
    }
    if (state.phase === "reset") {
      if (state.global) await setSandboxProperty(regex, "lastIndex", 0, budget, true, context, true, state.property);
      state.property = {phase: "init"}; state.phase = "exec";
    }
    while (true) {
      if (state.phase === "exec") {
        if (state.exec === undefined) budget.visitNode();
        state.result = await regexExec(regex, value, budget, context, state.exec ??= {phase: "read", property: {phase: "init"}});
        delete state.exec;
        if (!state.global) return state.result;
        if (state.result === null) return state.matches.length === 0 ? null : state.matches;
        state.phase = "match";
      }
      if (state.phase === "match") {state.field = await read(state.result, "0"); state.phase = "match-string";}
      if (state.phase === "match-string") {
        const value = state.field;
        const primitive = value !== null && typeof value === "object"
          ? await objectToPrimitive(value, budget, context, new Set(), "string", false,
            state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : value;
        if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
        state.field = String(primitive); delete state.conversion; delete state.result; state.phase = "match-admit";
      }
      if (state.phase === "match-admit") {budget.allocateString(state.field as string); state.phase = "collect";}
      if (state.phase === "collect") {
        const text = state.field as string;
        budget.allocateArrayLength(state.matches.length + 1); state.matches.push(text);
        delete state.field;
        state.phase = text.length === 0 ? "cursor" : "exec";
      }
      if (state.phase === "cursor") {state.field = await read(regex, "lastIndex"); state.phase = "cursor-number";}
      if (state.phase === "cursor-number") {
        const index = normalizeLastIndex(await sandboxNumber(state.field, budget, context, false,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}));
        state.position = advanceStringIndex(value, index, state.unicode!);
        delete state.field; delete state.conversion; state.phase = "advance";
      }
      if (state.phase === "advance") {
        await setSandboxProperty(regex, "lastIndex", state.position!, budget, true, context, true, state.property);
        state.property = {phase: "init"}; state.phase = "exec";
      }
    }
  } catch (error) {
    if (isFatalSandboxError(error) && (
      ["input-admit", "flags-admit", "match-admit"].includes(state.phase) && error.budget === "stringLength" ||
      state.phase === "collect" && error.budget === "arrayLength"
    )) resumableBudgetErrors.add(error);
    throw error;
  } finally { release(); }
}

function callStringRegexCursor(
  value: string,
  methodName: "match" | "matchAll",
  regex: SandboxRegex,
  budget: Budget,
  parent: CompileScope | undefined,
  context: SandboxCallContext | undefined
): SandboxValue | Promise<SandboxValue> {
  const operation = budget.acquireCompileOwner(false, parent?.owner);
  const compilation = new CompileScope(operation.owner);
  let cursor: SandboxValue;
  let flagsValue: SandboxValue;
  let flags: string | undefined;
  let matcher: SandboxRegex | undefined;
  const retained = {};
  budget.setRetainedValues(retained, () => [value, regex, cursor, flagsValue, flags, matcher]);
  const release = () => {
    budget.setRetainedValues(retained, undefined);
    compilation.dispose();
    operation.release();
  };
  const readCursor = () => {
    cursor = regex.lastIndex;
    const finish = (lastIndex: number) => {
      if (matcher !== undefined) {
        matcher.lastIndex = normalizeLastIndex(lastIndex);
        return restoreSandboxRegExpIterator({ matcher, input: value, exhausted: false }, undefined, budget);
      }
      return callMatchLikeMethod(value, methodName, [regex], compilation, lastIndex);
    };
    const lastIndex = sandboxNumber(cursor, budget, context);
    return lastIndex instanceof Promise ? lastIndex.then(finish) : finish(lastIndex);
  };
  const clone = (text: string) => {
    flags = text;
    flagsValue = undefined;
    matcher = createSandboxRegex(regex.source, flags, 0, compilation);
    flags = undefined;
    return readCursor();
  };
  const convertFlags = (value: SandboxValue) => {
    flagsValue = value;
    const text = sandboxString(value, budget, context);
    return text instanceof Promise ? text.then(clone) : clone(text);
  };
  try {
    let result: SandboxValue | Promise<SandboxValue>;
    if (methodName === "matchAll") {
      const descriptor = context?.getProperty === undefined
        ? getSandboxPropertyDescriptor(regex, "flags", budget) : undefined;
      const value = context?.getProperty !== undefined
        ? context.getProperty(regex, "flags")
        : descriptor !== undefined
          ? readPropertyDescriptor(descriptor, regex, context)
          : getRegexMember(regex, "flags", budget, context);
      result = value instanceof Promise ? value.then(convertFlags) : convertFlags(value);
    } else result = readCursor();
    if (result instanceof Promise) return result.finally(release);
    release();
    return result;
  } catch (error) {
    release();
    throw error;
  }
}

function callMatchLikeMethod(
  value: string,
  methodName: "match" | "matchAll" | "search",
  args: readonly SandboxValue[],
  compilation: CompileScope,
  lastIndex?: number
): SandboxValue {
  const regex = args[0];
  if (!isSandboxRegex(regex))
    throw new TypeError(`String#${methodName} requires a regex argument.`);
  if (methodName === "search") {
    const lastIndex = regex.lastIndex;
    if (!Object.is(lastIndex, 0)) regex.lastIndex = 0;
    const match = executeRegex(regex, value, 0, compilation.owner?.budget);
    if (!Object.is(regex.lastIndex, lastIndex)) regex.lastIndex = lastIndex;
    return match?.index ?? -1;
  }
  if (methodName === "match" && !regex.flags.includes("g"))
    return toMatchArray(executeRegex(regex, value, lastIndex ?? Number(regex.lastIndex), compilation.owner?.budget), value, compilation.owner?.budget);
  if (methodName === "match") regex.lastIndex = 0;
  const matcher =
    methodName === "matchAll"
      ? createSandboxRegex(regex.source, regex.flags, normalizeLastIndex(lastIndex ?? Number(regex.lastIndex)), compilation)
      : regex;
  if (methodName === "matchAll") {
    const prototype = getSandboxPrototype(matcher, compilation.owner?.budget);
    if (prototype !== null) setSandboxPrototype(matcher, prototype, compilation.owner?.budget);
    return restoreSandboxRegExpIterator({ matcher, input: value, exhausted: false }, undefined, compilation.owner?.budget);
  }
  const matches = collectRegexMatches(matcher, value, matcher.flags.includes("g"), compilation.owner?.budget, {matches: [], lastIndex: Number(matcher.lastIndex)});
  if (matches.length === 0) return null;
  const result = matches.map((match) => match.text);
  const prototype = getSandboxPrototype(result, compilation.owner?.budget);
  if (prototype !== null) setSandboxPrototype(result, prototype, compilation.owner?.budget);
  return result;
}

type RegexCollectionState = {matches: RegexMatch[]; lastIndex: number; matcher?: RegexMatchProgress};

function collectRegexMatches(regex: SandboxRegex, value: string, all: boolean, budget?: Budget,
  state: RegexCollectionState = {matches: [], lastIndex: 0}) {
  do {
    const match = state.matcher?.phase === "done" ? state.matcher.match!
      : executeRegex(regex, value, state.lastIndex, budget, state.matcher ??= createRegexMatchProgress());
    if (match === null) break;
    try { budget?.allocateArrayLength(state.matches.length + 1); }
    catch (error) {
      if (isFatalSandboxError(error) && error.budget === "arrayLength") resumableBudgetErrors.add(error);
      throw error;
    }
    state.matches.push(match);
    state.lastIndex = match.index + match.text.length;
    if (all && match.text.length === 0) regex.lastIndex = state.lastIndex = advanceStringIndex(value, state.lastIndex, regex.flags.includes("u") || regex.flags.includes("v"));
    delete state.matcher;
  } while (all);
  return state.matches;
}
