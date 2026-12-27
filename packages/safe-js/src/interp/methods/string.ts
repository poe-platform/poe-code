import {reflectionMethods} from "../reflection-frame.js";
import type {PropertyOperationState} from "../property-operation-state.js";
import type {PrimitiveConversionState} from "../string-coercion.js";
import type { Expression } from "../../parse.js";
import { types } from "#safe-js-platform";
import { Budget } from "../budget.js";
import { invokeBuiltinClosure } from "../builtin-call.js";
import { CompileScope } from "../regex/compile-guard.js";
import { advanceStringIndex, normalizeLastIndex } from "../regex/engine.js";
import { sandboxNumber, sandboxString } from "../string-coercion.js";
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
import { executeRegex, getRegexMember, regexExec, regexFlagProperties, regexSearch, toMatchArray } from "./regex.js";
import { restoreSandboxRegExpIterator } from "../regexp-iterator.js";
import { changeStringLocaleCase, compareStringLocale } from "./string-locale.js";
import { createStringHtml, stringHtmlMethods } from "./string-html.js";
import { callStringSearch } from "./string-search.js";
import { callStringRange } from "./string-range.js";
import { callStringPadding } from "./string-padding.js";

const nativeStringPrototype = String.prototype;
const nativeObjectPrototype = Object.prototype;
const nativeStringSplit = nativeStringPrototype.split;
const nativeSplitSymbol = Symbol.split;
const nativeSplitDescriptor = Object.getOwnPropertyDescriptor;
const nativeSplitPrototype = Object.getPrototypeOf;
const nativeSplitApply = Reflect.apply;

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
      if (property !== "replace" && property !== "replaceAll") budget.setRetainedValues(retainedReceiver, () => [receiver]);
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
  if (property === "replace" || property === "replaceAll") reflectionMethods.set(method, property === "replace" ? "String.replace" : "String.replaceAll");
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
  if (methodName === "replace" || methodName === "replaceAll")
    return callReplaceLikeMethod(value, methodName, args, budget, callClosure, context);
  const fallback = (coercePattern = false) => {
    const apply = (string: string) => {
      if (coercePattern && (methodName === "match" || methodName === "matchAll" || methodName === "search"))
        return callStringPattern(string, methodName, args[0], budget, parent, context);
      const useRegex = isSandboxRegex(args[0]) && !coercePattern;
      if (methodName === "split") return callSplit(string, args, budget, useRegex, parent, context);
      return callStringMethodBody(string, methodName, args, budget, parent, context);
    };
    return typeof value === "string" ? apply(value) : Promise.resolve(sandboxString(value, budget, context)).then(apply);
  };
  const symbol = methodName === "match" ? Symbol.match
    : methodName === "search" ? Symbol.search
    : methodName === "matchAll" ? Symbol.matchAll
    : methodName === "split" ? Symbol.split : undefined;
  const pattern = args[0];
  if (symbol !== undefined && types.isRegExp(pattern))
    throw new TypeError(`String#${methodName} does not accept unbranded host RegExp values.`);
  if (symbol === undefined || pattern === null || (typeof pattern !== "object" && typeof pattern !== "function")) return fallback();
  const readProperty = (key: PropertyKey) => context?.getProperty !== undefined
    ? context.getProperty(pattern, key)
    : key === "flags" && isSandboxRegex(pattern) && getSandboxPropertyDescriptor(pattern, key, budget) === undefined
      ? getRegexMember(pattern, key, budget, context) : getSandboxDataProperty(pattern, key, budget);
  const dispatch = () => {
    const overriddenRegex = isSandboxRegex(pattern) && getSandboxPropertyDescriptor(pattern, symbol, budget) !== undefined;
    const applyHook = (hook: SandboxValue) => {
      if (hook === null || hook === undefined) return fallback(overriddenRegex ||
        (context?.getProperty !== undefined && (!isSandboxRegex(pattern) || hasExplicitSandboxPrototype(pattern))));
      if (!isSandboxClosure(hook)) throw new TypeError(`String#${methodName} symbol hook must be callable.`);
      return invokeBuiltinClosure(hook, symbol === Symbol.split ? [value, args[1]] : [value], budget, context, pattern);
    };
    const hook = readProperty(symbol);
    return hook instanceof Promise ? hook.then(applyHook) : applyHook(hook);
  };
  if (methodName === "matchAll") {
    const checkFlags = (flags: SandboxValue) => {
      const checkText = (text: string) => {
        if (!text.includes("g")) throw new TypeError(`String#${methodName} requires a global regex.`);
        return dispatch();
      };
      const text = sandboxString(flags, budget, context);
      return typeof text === "string" ? checkText(text) : text.then(checkText);
    };
    const checkMatch = (match: SandboxValue) => {
      if (!(match === undefined ? isSandboxRegex(pattern) : Boolean(match))) return dispatch();
      const flags = readProperty("flags");
      return flags instanceof Promise ? flags.then(checkFlags) : checkFlags(flags);
    };
    const match = readProperty(Symbol.match);
    return match instanceof Promise ? match.then(checkMatch) : checkMatch(match);
  }
  return dispatch();
}

function callStringMethodBody(
  value: string,
  methodName: StringMethodName,
  args: readonly SandboxValue[],
  budget: Budget,
  parent?: CompileScope,
  context?: SandboxCallContext
): SandboxValue | Promise<SandboxValue> {
  if (Object.hasOwn(stringHtmlMethods, methodName)) {
    return createStringHtml(value, stringHtmlMethods[methodName as keyof typeof stringHtmlMethods], args[0], budget, context);
  }
  if (methodName === "startsWith" || methodName === "endsWith" || methodName === "includes" || methodName === "indexOf" || methodName === "lastIndexOf") {
    if (args.slice(0, 2).every(argument => argument === null || (typeof argument !== "object" && typeof argument !== "function")))
      return value[methodName](args[0] as string, args[1] as number | undefined);
    return callStringSearch(value, methodName, args, budget, context);
  }
  if (methodName === "concat" && args.some(argument => argument !== null && typeof argument === "object")) {
    return callConcat(value, args, budget, context);
  }
  if (methodName === "slice" || methodName === "substring" || methodName === "substr") {
    if (args.slice(0, 2).every(argument => argument === null || (typeof argument !== "object" && typeof argument !== "function")))
      return budget.allocateString(value[methodName](args[0] as number, args[1] as number | undefined));
    return callStringRange(value, methodName, args, budget, context);
  }
  if (methodName === "normalize") {
    const form = args[0];
    if (form === null || (typeof form !== "object" && typeof form !== "function"))
      return budget.allocateString(value.normalize(form as string | undefined));
    const converted = sandboxString(form, budget, context);
    if (typeof converted === "string") return budget.allocateString(value.normalize(converted));
    const release = retainValues(budget, () => [value, ...args]);
    return converted.then(text => budget.allocateString(value.normalize(text))).finally(release);
  }
  if (methodName === "padStart" || methodName === "padEnd") {
    if (args.slice(0, 2).every(argument => argument === null || (typeof argument !== "object" && typeof argument !== "function")))
      return budget.allocateString(value[methodName](args[0] as number, args[1] as string | undefined));
    return callStringPadding(value, methodName, args, budget, context);
  }
  if (methodName === "repeat" || methodName === "at" || methodName === "charAt" || methodName === "charCodeAt" || methodName === "codePointAt") {
    const apply = (number: number) => {
      const result = value[methodName](number);
      return typeof result === "string" ? budget.allocateString(result) : result;
    };
    const number = sandboxNumber(args[0], budget, context);
    if (typeof number === "number") return apply(number);
    const release = retainValues(budget, () => [value, ...args]);
    return number.then(apply).finally(release);
  }

  if (methodName === "isWellFormed") {
    for (let index = 0; index < value.length; index++) {
      const codeUnit = value.charCodeAt(index);
      if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
        const nextCodeUnit = value.charCodeAt(index + 1);
        if (!(nextCodeUnit >= 0xdc00 && nextCodeUnit <= 0xdfff)) {
          return false;
        }
        index++;
      } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
        return false;
      }
    }
    return true;
  }

  if (methodName === "toWellFormed") {
    budget.allocateString(value);
    let result = "";
    let spanStart = 0;
    for (let index = 0; index < value.length; index++) {
      const codeUnit = value.charCodeAt(index);
      if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
        const nextCodeUnit = value.charCodeAt(index + 1);
        if (nextCodeUnit >= 0xdc00 && nextCodeUnit <= 0xdfff) {
          index++;
          continue;
        }
      } else if (codeUnit < 0xdc00 || codeUnit > 0xdfff) {
        continue;
      }
      result += value.slice(spanStart, index) + "\ufffd";
      spanStart = index + 1;
    }
    return budget.allocateString(result + value.slice(spanStart));
  }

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

  if (methodName === "toLocaleLowerCase" || methodName === "toLocaleUpperCase")
    return changeStringLocaleCase(value, methodName, args, budget, context);
  if (methodName === "localeCompare")
    return compareStringLocale(value, args, budget, context);

  const operation = budget.acquireCompileOwner(false, parent?.owner);
  const compilation = new CompileScope(operation.owner);
  try {
    if (methodName === "match" || methodName === "matchAll" || methodName === "search") {
      return callMatchLikeMethod(value, methodName, args, compilation);
    }

    switch (methodName) {
      case "concat":
        return budget.allocateString(value.concat(...args as string[]));
      case "toLowerCase":
        return budget.allocateString(value.toLowerCase());
      case "toUpperCase":
        return budget.allocateString(value.toUpperCase());
      case "trim":
        return budget.allocateString(value.trim());
      case "trimEnd":
        return budget.allocateString(value.trimEnd());
      case "trimStart":
        return budget.allocateString(value.trimStart());
    }
  } finally {
    compilation.dispose();
    operation.release();
  }
}

async function callConcat(
  value: string,
  args: readonly SandboxValue[],
  budget: Budget,
  context?: SandboxCallContext
): Promise<string> {
  let result = budget.allocateString(value);
  const release = retainValues(budget, () => [result]);
  try {
    for (const argument of args) {
      const text = sandboxString(argument, budget, context);
      result = budget.allocateString(result + (typeof text === "string" ? text : await text));
    }
    return result;
  } finally {
    release();
  }
}

type StringReplacementState = {
  phase: "init" | "match" | "flags" | "flags-string" | "hook" | "hook-call" | "value" | "search" | "replacement" | "replace" | "callback" | "result";
  property: PropertyOperationState; conversion?: PrimitiveConversionState;
  field?: SandboxValue; hook?: SandboxValue; value?: string; search?: string | SandboxRegex;
  replacement?: string | SandboxClosure; useRegex?: boolean;
  offset?: number; copiedThrough?: number; output?: string;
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
    const length = literalReplacementLength(value, search, replacement, methodName === "replaceAll", budget);
    const release = budget.reserveString(length);
    try {
      const result = methodName === "replace" ? value.replace(search, replacement) : value.replaceAll(search, replacement);
      budget.visitNode();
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
  const string = (input: SandboxValue) => sandboxString(input, budget, context, undefined,
    state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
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
      const flags = await string(state.field);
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
      state.value = await string(value); delete state.conversion; state.phase = "search";
    }
    if (state.phase === "search") {
      state.search = state.useRegex ? search as SandboxRegex : await string(search);
      delete state.conversion; state.phase = "replacement";
    }
    if (state.phase === "replacement") {
      state.replacement = isSandboxClosure(replacement) ? replacement : await string(replacement);
      delete state.conversion; state.phase = "replace";
    }
    if (isSandboxRegex(state.search)) return await replaceRegex(state.value!, state.search, state.replacement!, budget, callClosure, context);
    if (typeof state.replacement === "string")
      return callReplaceLikeMethod(state.value!, methodName, [state.search!, state.replacement], budget, callClosure, context);
    if (state.phase === "replace") {
      state.offset = state.value!.indexOf(state.search!); state.copiedThrough = 0; state.output = ""; state.phase = "callback";
    }
    while (state.offset! !== -1) {
      if (state.phase === "callback") {
        state.field = await callClosure(state.replacement!, [state.search!, state.offset!, state.value!]); state.phase = "result";
      }
      const text = await string(state.field);
      state.output = budget.allocateString(state.output! + state.value!.slice(state.copiedThrough, state.offset) + text);
      state.copiedThrough = state.offset! + state.search!.length;
      const next = state.offset! + Math.max(1, state.search!.length);
      state.offset = methodName === "replace" || next > state.value!.length ? -1 : state.value!.indexOf(state.search!, next);
      delete state.field; delete state.conversion; state.phase = "callback";
    }
    return budget.allocateString(state.output! + state.value!.slice(state.copiedThrough));
  } finally { release(); }
  })();
}

function literalReplacementLength(
  value: string,
  search: string,
  replacement: string,
  all: boolean,
  budget: Budget
): number {
  let count = 0;
  let positions = 0;
  if (search === "") {
    count = all ? value.length + 1 : 1;
    positions = all ? value.length * (value.length + 1) / 2 : 0;
  } else {
    for (let offset = value.indexOf(search); offset !== -1; offset = value.indexOf(search, offset + search.length)) {
      budget.visitNode();
      count += 1;
      positions += offset;
      if (!all) break;
    }
  }
  if (count === 0) return value.length;

  // Literal searches have no captures: only these four substitution tokens expand.
  let literal = 0;
  let matches = 0;
  let prefixes = 0;
  let suffixes = 0;
  for (let index = 0; index < replacement.length; index += 1) {
    budget.visitNode();
    if (replacement[index] === "$") {
      const token = replacement[index + 1];
      if (token === "$" || token === "&" || token === "`" || token === "'") {
        if (token === "$") literal += 1;
        else if (token === "&") matches += 1;
        else if (token === "`") prefixes += 1;
        else suffixes += 1;
        index += 1;
        continue;
      }
    }
    literal += 1;
  }
  return value.length - count * search.length
    + count * (literal + matches * search.length)
    + prefixes * positions
    + suffixes * (count * (value.length - search.length) - positions);
}

async function replaceRegex(
  value: string,
  regex: SandboxRegex,
  replacement: string | SandboxClosure,
  budget: Budget,
  callClosure: (closure: SandboxClosure, args: readonly SandboxValue[]) => Promise<SandboxValue>,
  context?: SandboxCallContext
): Promise<string> {
  if (getSandboxRegexPattern(regex).groups !== undefined || hasRegexPropertyOverride(regex, ["exec", "flags", ...Object.keys(regexFlagProperties)], budget))
    return regexReplace(value, regex, replacement, budget, callClosure, context);
  if (regex.flags.includes("g")) regex.lastIndex = 0;
  const cursor = regex.lastIndex;
  let result = "";
  const retained = {};
  budget.setRetainedValues(retained, () => [value, regex, cursor, replacement, result]);
  try {
    const lastIndex = await sandboxNumber(cursor, budget, context);
    const matches = collectRegexMatches(regex, value, regex.flags.includes("g"), budget, lastIndex);
    let copiedThrough = 0;
    for (const match of matches) {
      result += value.slice(copiedThrough, match.index);
      result +=
        typeof replacement === "string"
          ? await expandReplacement(replacement, match.text, match.captures, value, match.index, budget, context)
          : await sandboxString(
              await callClosure(replacement, [match.text, ...match.captures, match.index, value]),
              budget,
              context
            );
      copiedThrough = match.index + match.text.length;
    }
    result += value.slice(copiedThrough);
    return budget.allocateString(result);
  } finally {
    budget.setRetainedValues(retained, undefined);
  }
}

function readReplacementProperty(target: SandboxValue, key: string, budget: Budget, context?: SandboxCallContext): SandboxValue | Promise<SandboxValue> {
  if (context?.getProperty !== undefined) return context.getProperty(target, key);
  const descriptor = getSandboxPropertyDescriptor(target, key, budget);
  if (descriptor !== undefined) return readPropertyDescriptor(descriptor, target, context);
  return isSandboxRegex(target) ? getRegexMember(target, key, budget, context) : undefined;
}

export async function regexReplace(
  input: SandboxValue,
  regex: SandboxValue,
  replacementInput: SandboxValue,
  budget: Budget,
  callClosure: (closure: SandboxClosure, args: readonly SandboxValue[]) => Promise<SandboxValue>,
  context?: SandboxCallContext
): Promise<string> {
  if (regex === null || typeof regex !== "object") throw new TypeError("RegExp replace requires an object receiver.");
  let value: string | undefined;
  let replacement: string | SandboxClosure | undefined;
  const matches: SandboxValue[] = [];
  let current: SandboxValue;
  let field: SandboxValue;
  let groups: SandboxValue;
  let matched: string | undefined;
  let captures: (string | undefined)[] = [];
  let result = "";
  let flags: string | undefined;
  const release = retainValues(budget, () => [input, value, regex, replacementInput, replacement, matches, current, field, groups, matched, captures, result, flags]);
  try {
    value = await sandboxString(input, budget, context);
    input = undefined;
    replacement = isSandboxClosure(replacementInput) ? replacementInput : await sandboxString(replacementInput, budget, context);
    replacementInput = undefined;
    if (isSandboxRegex(regex) && getSandboxRegexPattern(regex).groups === undefined && !hasRegexPropertyOverride(regex, ["exec", "flags", ...Object.keys(regexFlagProperties)], budget)) {
      release();
      return await replaceRegex(value, regex, replacement, budget, callClosure, context);
    }
    field = await readReplacementProperty(regex, "flags", budget, context);
    flags = await sandboxString(field, budget, context);
    field = undefined;
    const global = flags.includes("g");
    const fullUnicode = flags.includes("u") || flags.includes("v");
    flags = undefined;
    if (global) await setSandboxProperty(regex, "lastIndex", 0, budget, true, context);
    while (true) {
      budget.visitNode();
      current = await regexExec(regex, value, budget, context);
      if (current === null) break;
      budget.allocateArrayLength(matches.length + 1);
      matches.push(current);
      if (!global) break;
      field = await readReplacementProperty(current, "0", budget, context);
      matched = await sandboxString(field, budget, context);
      field = undefined;
      if (matched.length === 0) {
        field = await readReplacementProperty(regex, "lastIndex", budget, context);
        const index = normalizeLastIndex(await sandboxNumber(field, budget, context));
        const point = fullUnicode ? value.codePointAt(index) : undefined;
        await setSandboxProperty(regex, "lastIndex", index + (point !== undefined && point > 0xffff ? 2 : 1), budget, true, context);
        field = undefined;
      }
      matched = undefined;
      current = undefined;
    }
    let copiedThrough = 0;
    for (current of matches) {
      field = await readReplacementProperty(current, "length", budget, context);
      const count = Math.max(normalizeLastIndex(await sandboxNumber(field, budget, context)) - 1, 0);
      field = await readReplacementProperty(current, "0", budget, context);
      matched = await sandboxString(field, budget, context);
      field = await readReplacementProperty(current, "index", budget, context);
      const number = await sandboxNumber(field, budget, context);
      const position = Math.min(Math.max(Number.isNaN(number) ? 0 : Math.trunc(number), 0), value.length);
      field = undefined;
      captures = [];
      budget.allocateArrayLength(count);
      for (let index = 1; index <= count; index++) {
        budget.visitNode();
        field = await readReplacementProperty(current, String(index), budget, context);
        captures.push(field === undefined ? undefined : await sandboxString(field, budget, context));
        field = undefined;
      }
      groups = await readReplacementProperty(current, "groups", budget, context);
      let text: string;
      if (typeof replacement === "string") {
        if (groups === null) throw new TypeError("Replacement groups cannot be null.");
        if (groups !== undefined && typeof groups !== "object") {
          groups = createSandboxBox(groups);
          budget.chargeDataUsage(measureSandboxData([groups]));
        }
        text = await expandReplacement(replacement, matched, captures, value, position, budget, context, groups);
      } else {
        const args: SandboxValue[] = [matched, ...captures, position, value];
        if (groups !== undefined) args.push(groups);
        budget.allocateArrayLength(args.length);
        field = await callClosure(replacement, args);
        text = await sandboxString(field, budget, context);
        field = undefined;
      }
      if (position >= copiedThrough) {
        result = budget.allocateString(result + value.slice(copiedThrough, position) + text);
        copiedThrough = position + matched.length;
      }
      matched = undefined;
      captures = [];
      groups = undefined;
    }
    return budget.allocateString(result + value.slice(copiedThrough));
  } finally {
    release();
  }
}

async function expandReplacement(
  replacement: string,
  match: string,
  captures: (string | undefined)[],
  input: string,
  matchIndex: number,
  budget: Budget,
  context?: SandboxCallContext,
  groups?: SandboxValue
): Promise<string> {
  let result = "";
  const release = retainValues(budget, () => [replacement, match, captures, input, groups, result]);
  try {
    for (let index = 0; index < replacement.length; index += 1) {
      budget.visitNode();
      budget.allocateString(result);
      const character = replacement.charAt(index);
      if (character !== "$") {
        result += character;
        continue;
      }

      const token = replacement.charAt(index + 1);
      if (token === "$") {
        result += "$";
      } else if (token === "&") {
        result += match;
      } else if (token === "`") {
        result += input.slice(0, matchIndex);
      } else if (token === "'") {
        result += input.slice(matchIndex + match.length);
      } else if (token === "<" && groups !== undefined) {
        const end = replacement.indexOf(">", index + 2);
        if (end === -1) {
          result += "$";
          continue;
        }
        const capture = await readReplacementProperty(groups, replacement.slice(index + 2, end), budget, context);
        if (capture !== undefined) result += await sandboxString(capture, budget, context);
        index = end;
        continue;
      } else if (token >= "0" && token <= "9") {
        let captureIndex = Number(token);
        const nextDigit = replacement.charAt(index + 2);
        if (nextDigit >= "0" && nextDigit <= "9") {
          const twoDigitIndex = Number(token + nextDigit);
          if (twoDigitIndex > 0 && twoDigitIndex <= captures.length) {
            captureIndex = twoDigitIndex;
            index += 1;
          }
        }
        if (captureIndex === 0 || captureIndex > captures.length) {
          result += "$";
          continue;
        }
        result += captures[captureIndex - 1] ?? "";
      } else {
        result += "$";
        continue;
      }
      index += 1;
    }
    return budget.allocateString(result);
  } finally {
    release();
  }
}

function callSplit(
  value: string,
  args: readonly SandboxValue[],
  budget: Budget,
  useRegex: boolean,
  parent?: CompileScope,
  context?: SandboxCallContext
): SandboxValue[] | Promise<SandboxValue[]> {
  const pattern = args[0];
  let separator: string | SandboxRegex | undefined;
  const release = retainValues(budget, () => [value, ...args, separator]);
  const withLimit = (number: number): SandboxValue[] | Promise<SandboxValue[]> => {
    const limit = number >>> 0;
    const converted = useRegex || pattern === undefined ? pattern : sandboxString(pattern, budget, context);
    const split = (converted: string | SandboxRegex | undefined) => {
      separator = converted;
      const result = splitNormalized(value, converted, limit, budget, parent);
      const prototype = getSandboxPrototype(result, budget);
      if (prototype !== null) setSandboxPrototype(result, prototype, budget);
      return result;
    };
    return converted instanceof Promise ? converted.then(split) : split(converted as string | SandboxRegex | undefined);
  };
  try {
    const limit = args[1] === undefined ? 2 ** 32 - 1 : sandboxNumber(args[1], budget, context);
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
  const arrayLimit = budget.limits.arrayLength;
  if (arrayLimit !== undefined) {
    let count = 1;
    if (separator === "") {
      count = Math.min(value.length, limit);
    } else if (separator !== undefined) {
      let offset = 0;
      // Count only far enough to admit the guest limit or reject the host
      // limit. No parts array is created during this bounded preflight.
      while (count < limit && count <= arrayLimit) {
        const index = value.indexOf(separator, offset);
        if (index === -1) break;
        count++;
        offset = index + separator.length;
      }
    }
    budget.allocateArrayLength(count);
    // If checks are suspended, admission succeeds even beyond arrayLimit;
    // the native call must still honor the original guest limit.
  }
  const split = value.split;
  // Select the method before checking its dispatch path: a native getter may
  // install a Symbol.split hook. Hook results can have foreign aliases.
  const owned = runResources.getStore()?.nativeDataResults !== true &&
    split === nativeStringSplit && (separator === undefined || (
      nativeSplitPrototype(nativeStringPrototype) === nativeObjectPrototype &&
      nativeSplitPrototype(nativeObjectPrototype) === null &&
      nativeSplitDescriptor(nativeStringPrototype, nativeSplitSymbol) === undefined &&
      nativeSplitDescriptor(nativeObjectPrototype, nativeSplitSymbol) === undefined
    ));
  const nativeResult = nativeSplitApply(split, value, [separator, limit]) as string[];
  // Establish private storage before budget or iterator callbacks can expose it.
  const result = owned ? createIntrinsicArray(nativeResult) as string[] : nativeResult;
  budget.allocateArrayLength(result.length);
  // Admit the container before checking each string. Foreign hook outputs keep
  // their original identity and fresh observations.
  for (const part of result) budget.allocateString(part);
  return result;
}

async function callStringPattern(
  value: string,
  methodName: "match" | "matchAll" | "search",
  pattern: SandboxValue,
  budget: Budget,
  parent: CompileScope | undefined,
  context: SandboxCallContext | undefined
): Promise<SandboxValue> {
  const operation = budget.acquireCompileOwner(false, parent?.owner);
  const compilation = new CompileScope(operation.owner);
  const retainedPattern = {};
  let regex: SandboxRegex | undefined;
  let hook: SandboxValue;
  budget.setRetainedValues(retainedPattern, () => [value, pattern, regex, hook]);
  try {
    const source = pattern === undefined ? "" : await sandboxString(pattern, budget, context);
    regex = createSandboxRegex(source, methodName === "matchAll" ? "g" : "", 0, compilation);
    const symbol = methodName === "match" ? Symbol.match : methodName === "matchAll" ? Symbol.matchAll : Symbol.search;
    const descriptor = context?.getProperty === undefined ? getSandboxPropertyDescriptor(regex, symbol, budget) : undefined;
    if (context?.getProperty !== undefined || descriptor !== undefined) {
      hook = await (context?.getProperty !== undefined
        ? context.getProperty(regex, symbol) : readPropertyDescriptor(descriptor!, regex, context));
      if (!isSandboxClosure(hook)) throw new TypeError(`RegExp Symbol.${methodName} must be callable.`);
      return await invokeBuiltinClosure(hook, [value], budget, context, regex);
    }
    return callMatchLikeMethod(value, methodName, [regex], compilation);
  } finally {
    budget.setRetainedValues(retainedPattern, undefined);
    compilation.dispose();
    operation.release();
  }
}

export async function regexMatch(
  input: SandboxValue,
  regex: SandboxValue,
  budget: Budget,
  context?: SandboxCallContext
): Promise<SandboxValue> {
  if (regex === null || typeof regex !== "object") throw new TypeError("RegExp match requires an object receiver.");
  let value: string | undefined;
  const matches: SandboxValue[] = [];
  const prototype = getSandboxPrototype(matches, budget);
  if (prototype !== null) setSandboxPrototype(matches, prototype, budget);
  let result: SandboxValue;
  let matched: SandboxValue;
  let cursor: SandboxValue;
  let flagsValue: SandboxValue;
  let flags: string | undefined;
  const release = retainValues(budget, () => [input, value, regex, matches, result, matched, cursor, flagsValue, flags]);
  const read = (target: SandboxValue, key: PropertyKey) => {
    if (context?.getProperty !== undefined) return context.getProperty(target, key);
    const descriptor = getSandboxPropertyDescriptor(target, key, budget);
    return descriptor === undefined ? undefined : readPropertyDescriptor(descriptor, target, context);
  };
  try {
    value = await sandboxString(input, budget, context);
    input = undefined;
    if (isSandboxRegex(regex) && !hasRegexPropertyOverride(regex, ["exec", "flags", ...Object.keys(regexFlagProperties)], budget)) {
      release();
      return await callStringMethodBody(value, "match", [regex], budget, context?.compilation, context);
    }
    flagsValue = await read(regex, "flags");
    flags = await sandboxString(flagsValue, budget, context);
    flagsValue = undefined;
    if (!flags.includes("g")) return await regexExec(regex, value, budget, context);
    const fullUnicode = flags.includes("u") || flags.includes("v");
    flags = undefined;
    await setSandboxProperty(regex, "lastIndex", 0, budget, true, context);
    while (true) {
      budget.visitNode();
      result = await regexExec(regex, value, budget, context);
      if (result === null) return matches.length === 0 ? null : matches;
      const descriptor = context?.getProperty === undefined
        ? getSandboxPropertyDescriptor(result, "0", budget) : undefined;
      matched = await (context?.getProperty !== undefined ? context.getProperty(result, "0")
        : descriptor === undefined ? undefined : readPropertyDescriptor(descriptor, result, context));
      const text = await sandboxString(matched, budget, context);
      matched = undefined;
      budget.allocateArrayLength(matches.length + 1);
      matches.push(text);
      if (text.length === 0) {
        cursor = await read(regex, "lastIndex");
        const index = normalizeLastIndex(await sandboxNumber(cursor, budget, context));
        const point = fullUnicode ? value.codePointAt(index) : undefined;
        await setSandboxProperty(regex, "lastIndex", index + (point !== undefined && point > 0xffff ? 2 : 1), budget, true, context);
        cursor = undefined;
      }
      result = undefined;
    }
  } finally {
    release();
  }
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
  const matches = collectRegexMatches(matcher, value, matcher.flags.includes("g"), compilation.owner?.budget, Number(matcher.lastIndex));
  if (matches.length === 0) return null;
  const result = matches.map((match) => match.text);
  const prototype = getSandboxPrototype(result, compilation.owner?.budget);
  if (prototype !== null) setSandboxPrototype(result, prototype, compilation.owner?.budget);
  return result;
}

function collectRegexMatches(regex: SandboxRegex, value: string, all: boolean, budget?: Budget, lastIndex = 0) {
  const matches = [];
  do {
    const match = executeRegex(regex, value, lastIndex, budget);
    if (match === null) break;
    budget?.allocateArrayLength(matches.length + 1);
    matches.push(match);
    lastIndex = match.index + match.text.length;
    if (all && match.text.length === 0) regex.lastIndex = lastIndex = advanceStringIndex(value, lastIndex, regex.flags.includes("u") || regex.flags.includes("v"));
  } while (all);
  return matches;
}
