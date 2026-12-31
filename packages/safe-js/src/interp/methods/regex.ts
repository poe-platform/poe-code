import type {PrimitiveConversionState} from "../string-coercion.js";
import type {PropertyOperationState} from "../property-operation-state.js";
import {createNativeStringFrame} from "../native-string-frame.js";
import {
  createSandboxClosure,
  getSandboxRegexPattern,
  getRegexProperties,
  isSandboxClosure,
  isSandboxRegex,
  type SandboxCallContext,
  type SandboxRegex,
  type SandboxValue
} from "../values.js";
import { createRegexMatchProgress, matchRegex, type RegexMatchProgress, type RegexMatch } from "../regex/engine.js";
import {isFatalSandboxError, resumableBudgetErrors, type Budget} from "../budget.js";
import { invokeBuiltinClosure } from "../builtin-call.js";
import { getSandboxPropertyDescriptor, getSandboxPrototype, hasExplicitSandboxPrototype, setSandboxPrototype } from "../object-model.js";
import { readPropertyDescriptor } from "../accessors.js";
import { retainValues } from "../resources.js";
import { objectToPrimitive, sandboxNumber } from "../string-coercion.js";
import { setSandboxProperty } from "../interpreter.js";

type RegexSearchState = {
  phase: "input" | "input-admit" | "previous" | "reset" | "exec" | "current" | "restore" | "index";
  property: PropertyOperationState; conversion?: PrimitiveConversionState; exec?: RegexExecState;
  string?: string; previous?: SandboxValue; result?: SandboxValue;
};

export async function regexSearch(target: SandboxValue, input: SandboxValue, budget: Budget, context?: SandboxCallContext): Promise<SandboxValue> {
  if (target === null || typeof target !== "object") throw new TypeError("RegExp search requires an object receiver.");
  const frame = context?.reflectionFrame?.operation === "RegExp.search" ? context.reflectionFrame : undefined;
  const state: RegexSearchState = frame?.state as unknown as RegexSearchState | undefined ?? {phase: "input", property: {phase: "init"}};
  if (frame !== undefined) frame.state = state as unknown as SandboxValue;
  const release = retainValues(budget, () => [target, state.phase === "input" ? input : undefined, state.phase === "exec" ? undefined : state.string, state.previous, state.result, state.conversion?.hook]);
  const read = (value: SandboxValue, key: PropertyKey) => {
    if (context?.getProperty !== undefined) return context.getProperty(value, key, context.sourceReference, state.property);
    const descriptor = getSandboxPropertyDescriptor(value, key, budget);
    return descriptor === undefined ? undefined : readPropertyDescriptor(descriptor, value, context);
  };
  try {
    if (state.phase === "input") {
      const primitive = input !== null && typeof input === "object"
        ? await objectToPrimitive(input, budget, context, new Set(), "string", false,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : input;
      if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
      state.string = String(primitive); delete state.conversion; state.phase = "input-admit";
    }
    if (state.phase === "input-admit") {
      budget.allocateString(state.string!); state.phase = "previous";
    }
    if (state.phase === "previous") {
      state.previous = await read(target, "lastIndex"); state.property = {phase: "init"}; state.phase = "reset";
    }
    if (state.phase === "reset") {
      if (!Object.is(state.previous, 0)) await setSandboxProperty(target, "lastIndex", 0, budget, true, context, true, state.property);
      state.property = {phase: "init"}; state.phase = "exec";
    }
    if (state.phase === "exec") {
      state.result = await regexExec(target, state.string!, budget, context, state.exec ??= {phase: "read", property: {phase: "init"}});
      delete state.exec; state.phase = "current";
    }
    if (state.phase === "current") {
      const current = await read(target, "lastIndex"); state.property = {phase: "init"};
      state.phase = Object.is(current, state.previous) ? "index" : "restore";
    }
    if (state.phase === "restore") {
      await setSandboxProperty(target, "lastIndex", state.previous, budget, true, context, true, state.property);
      state.property = {phase: "init"}; state.phase = "index";
    }
    return state.result === null ? -1 : await read(state.result, "index");
  } catch (error) {
    if (frame !== undefined && state.phase === "input-admit" && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
    throw error;
  } finally { release(); }
}

export type RegexMethodName = "exec" | "test" | "toString";

const regexMethodNames = new Set<RegexMethodName>(["exec", "test", "toString"]);
export const regexFlagProperties: Readonly<Record<string, string>> = {
  hasIndices: "d", global: "g", ignoreCase: "i", multiline: "m",
  dotAll: "s", unicode: "u", unicodeSets: "v", sticky: "y"
};

export function isRegexMethodName(property: string | number): property is RegexMethodName {
  return typeof property === "string" && regexMethodNames.has(property as RegexMethodName);
}

export function getRegexMember(
  target: SandboxRegex,
  property: string | number,
  budget: Budget,
  context?: SandboxCallContext
): SandboxValue | Promise<SandboxValue> {
  if (property === "source") {
    const frame = context?.reflectionFrame;
    const state = (frame === undefined ? {index: 0, text: "", escaped: false, inClass: false}
      : frame.state ??= {index: 0, text: "", escaped: false, inClass: false}) as {
      index: number; text: string; escaped: boolean; inClass: boolean;
    };
    const release = retainValues(budget, () => [target, state]);
    try { return escapeRegexSource(target.source, budget, state); } finally { release(); }
  }
  if (property === "flags") {
    const frame = context?.reflectionFrame;
    const state = (frame === undefined ? context?.nativeStringFrame ?? createNativeStringFrame("regexp-flags", target)
      : frame.state ??= {phase: "flags", index: 0, text: ""}) as unknown as {
      phase: string; index: number; text: string; property?: PropertyOperationState;
    };
    if (state.phase === "init") state.phase = "flags";
    const entries = Object.entries(regexFlagProperties);
    const release = retainValues(budget, () => [target, state as unknown as SandboxValue]);
    const read = (): string | Promise<string> => {
      if (state.index === entries.length) return budget.allocateString(state.text);
      if (state.phase !== "read") { budget.visitNode(); state.phase = "read"; }
      const [key, flag] = entries[state.index];
      const descriptor = context?.getProperty === undefined
        ? getSandboxPropertyDescriptor(target, key, budget) : undefined;
      const value = context?.getProperty !== undefined
        ? context.getProperty(target, key, context.sourceReference, state.property ??= {phase: "init"})
        : descriptor !== undefined
          ? readPropertyDescriptor(descriptor, target, context)
          : target.flags.includes(flag);
      const append = (value: SandboxValue): string | Promise<string> => {
        if (value) state.text += flag;
        state.index++; state.phase = "flags"; delete state.property;
        return read();
      };
      return value instanceof Promise ? value.then(append) : append(value);
    };
    try {
      const result = read();
      if (result instanceof Promise) return result.finally(release);
      release();
      return result;
    } catch (error) {
      release();
      throw error;
    }
  }
  if (property === "lastIndex") return target.lastIndex;
  if (Object.hasOwn(regexFlagProperties, property)) return target.flags.includes(regexFlagProperties[property]);
  if (!isRegexMethodName(property)) {
    return undefined;
  }
  return createSandboxClosure({
    sandbox: true,
    name: property === "toString" ? "toString" : `RegExp#${property}`,
    call: (args, context) => callRegexMethod(context?.thisValue, property, args, budget, context)
  });
}

function escapeRegexSource(source: string, budget: Budget, state: {index: number; text: string; escaped: boolean; inClass: boolean}): string {
  while (state.index < source.length) {
    budget.visitNode();
    const character = String.fromCodePoint(source.codePointAt(state.index)!);
    if (character === "\n" || character === "\r" || character === "\u2028" || character === "\u2029") {
      if (state.escaped) state.text = state.text.slice(0, -1);
      state.text += character === "\n" ? "\\n" : character === "\r" ? "\\r" : character === "\u2028" ? "\\u2028" : "\\u2029";
      state.escaped = false;
    } else {
      if (!state.escaped && character === "[") state.inClass = true;
      if (!state.escaped && character === "]") state.inClass = false;
      state.text += character === "/" && !state.escaped && !state.inClass ? "\\/" : character;
      state.escaped = character === "\\" && !state.escaped;
    }
    budget.allocateString(state.text);
    state.index += character.length;
  }
  return budget.allocateString(state.text === "" ? "(?:)" : state.text);
}

export function setRegexMember(
  target: SandboxRegex,
  property: PropertyKey,
  value: SandboxValue,
  budget?: Budget
): void {
  const properties = getRegexProperties(target);
  if (!hasExplicitSandboxPrototype(target) && getSandboxPrototype(target, budget) === null && !Object.hasOwn(properties, property) &&
      (property === "source" || property === "flags" || Object.hasOwn(regexFlagProperties, property))) {
    throw new TypeError(`RegExp#${String(property)} is not writable.`);
  }
  if (!Reflect.set(properties, property, value)) throw new TypeError(`RegExp#${String(property)} is not writable.`);
}

type RegexExecutionState = {
  phase: "input" | "input-admit" | "exec" | "cursor" | "match" | "result";
  lastIndex?: number; matcher?: RegexMatchProgress;
  input?: string; cursor?: SandboxValue; conversion?: PrimitiveConversionState; exec?: RegexExecState;
};
export type RegexExecState = {
  phase: "read" | "call" | "builtin"; property: PropertyOperationState;
  method?: SandboxValue; builtin?: RegexExecutionState;
};

export async function callRegexMethod(
  target: SandboxValue,
  methodName: RegexMethodName,
  args: readonly SandboxValue[],
  budget: Budget,
  context?: SandboxCallContext,
  progress?: RegexExecutionState
): Promise<SandboxValue> {
  if (methodName === "toString") return regexToString(target, budget, context);
  if (target === null || typeof target !== "object" || (methodName === "exec" && !isSandboxRegex(target))) {
    throw new TypeError(`RegExp#${methodName} requires ${methodName === "exec" ? "a regex" : "an object"} receiver.`);
  }
  const frame = context?.reflectionFrame?.operation === `RegExp.${methodName}` ? context.reflectionFrame : undefined;
  const state: RegexExecutionState = progress ?? frame?.state as unknown as RegexExecutionState | undefined ?? {phase: "input"};
  if (frame !== undefined && progress === undefined) frame.state = state as unknown as SandboxValue;
  const release = retainValues(budget, () => [target, ...args, state]);
  try {
    if (state.phase === "input") {
      const value = args[0];
      const primitive = value !== null && typeof value === "object"
        ? await objectToPrimitive(value, budget, context, new Set(), "string", false,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : value;
      if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
      if (typeof value !== "string") state.input = String(primitive);
      delete state.conversion; state.phase = "input-admit";
    }
    const input = typeof args[0] === "string" ? args[0] : state.input!;
    if (state.phase === "input-admit") {budget.allocateString(input); state.phase = "exec";}
    if (methodName === "test") {
      release();
      return await regexExec(target, input, budget, context, state.exec ??= {phase: "read", property: {phase: "init"}}) !== null;
    }
    if (!isSandboxRegex(target)) throw new TypeError("RegExp execution requires a regex receiver.");
    if (state.phase === "exec") {state.cursor = target.lastIndex; state.phase = "cursor";}
    if (state.phase === "cursor") {
      state.lastIndex = await sandboxNumber(state.cursor, budget, context, false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
      delete state.cursor; delete state.conversion;
      state.matcher = createRegexMatchProgress(); state.phase = "match";
    }
    if (state.phase === "match") {
      executeRegex(target, input, state.lastIndex!, budget, state.matcher);
      state.phase = "result";
    }
    return toMatchArray(state.matcher!.match!, input, budget);
  } catch (error) {
    if (isFatalSandboxError(error) && (state.phase === "input-admit" && error.budget === "stringLength" ||
        state.phase === "result" && error.budget === "arrayLength" ||
        state.phase === "match" && error.budget === "dataSize"))
      resumableBudgetErrors.add(error);
    throw error;
  } finally { release(); }
}

export async function regexExec(
  target: SandboxValue,
  input: string,
  budget: Budget,
  context?: SandboxCallContext,
  state: RegexExecState = {phase: "read", property: {phase: "init"}}
): Promise<SandboxValue> {
  const release = retainValues(budget, () => [target, input, state.method]);
  try {
    if (state.phase === "read") {
      const descriptor = context?.getProperty === undefined ? getSandboxPropertyDescriptor(target, "exec", budget) : undefined;
      state.method = await (context?.getProperty !== undefined ? context.getProperty(target, "exec", context.sourceReference, state.property)
        : descriptor === undefined ? undefined : readPropertyDescriptor(descriptor, target, context));
      state.phase = isSandboxClosure(state.method) ? "call" : "builtin";
    }
    if (state.phase === "call") {
      release();
      const result = await invokeBuiltinClosure(state.method as import("../values.js").SandboxClosure, [input], budget, context, target);
      if (result !== null && typeof result !== "object") throw new TypeError("RegExp exec must return an object or null.");
      return result;
    }
    release();
    return await callRegexMethod(target, "exec", [input], budget, context, state.builtin ??= {phase: "input"});
  } finally { release(); }
}

export async function regexToString(
  target: SandboxValue,
  budget: Budget,
  context?: SandboxCallContext
): Promise<string> {
  if (target === null || typeof target !== "object")
    throw new TypeError("RegExp#toString requires an object receiver.");
  const state = context?.nativeStringFrame ?? createNativeStringFrame("regexp-to-string", target);
  const read = (key: "source" | "flags") => {
    if (context?.getProperty !== undefined) return context.getProperty(target, key, context.sourceReference,
      (state.property ??= {phase: "init"}) as PropertyOperationState);
    const descriptor = getSandboxPropertyDescriptor(target, key, budget);
    if (descriptor !== undefined) return readPropertyDescriptor(descriptor, target, context);
    return isSandboxRegex(target) ? getRegexMember(target, key, budget, context) : undefined;
  };
  const release = retainValues(budget, () => [target, state as unknown as SandboxValue]);
  try {
    if (state.phase === "init") state.phase = "source";
    for (;;) {
      switch (state.phase) {
        case "source": case "flags": {
          const key: "source" | "flags" = state.phase;
          state.value = await read(key);
          delete state.property;
          state.phase = key === "source" ? "source-string" : "flags-string";
          break;
        }
        case "source-string": case "flags-string": {
          const value = state.value;
          const primitive = value !== null && typeof value === "object"
            ? await objectToPrimitive(value, budget, context, new Set(), "string", false,
              state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : value;
          if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
          state.value = String(primitive);
          delete state.conversion;
          state.phase = state.phase === "source-string" ? "source-admit" : "flags-admit";
          break;
        }
        case "source-admit":
          state.text = budget.allocateString(state.value as string);
          state.value = undefined;
          state.phase = "flags";
          break;
        case "flags-admit": {
          const flags = budget.allocateString(state.value as string);
          state.text = `/${state.text}/${flags}`;
          state.value = undefined;
          state.phase = "finish";
          break;
        }
        case "finish": return budget.allocateString(state.text);
        default: throw new TypeError("Invalid RegExp string conversion phase.");
      }
    }
  } catch (error) {
    if (context?.nativeStringFrame === state && isFatalSandboxError(error) && error.budget === "stringLength" &&
        ["source-admit", "flags-admit", "finish"].includes(state.phase)) resumableBudgetErrors.add(error);
    throw error;
  } finally {release();}
}

export function executeRegex(target: SandboxRegex, input: string, lastIndex: number, budget?: Budget, progress?: RegexMatchProgress): RegexMatch | null {
  const pattern = getSandboxRegexPattern(target);
  const match = matchRegex(pattern, input, lastIndex, budget, progress);
  if (pattern.flags.global || pattern.flags.sticky) {
    target.lastIndex = match === null ? 0 : match.index + match.text.length;
  }
  return match;
}

export function toMatchArray(match: RegexMatch | null, input: string, budget?: Budget): SandboxValue {
  if (match === null) {
    return null;
  }
  budget?.allocateArrayLength(match.captures.length + 1);
  if (match.indices !== undefined) {
    budget?.allocateArrayLength(match.indices.length);
    budget?.allocateArrayLength(2);
  }
  const result = [match.text, ...match.captures] as SandboxValue[];
  const prototype = getSandboxPrototype(result, budget);
  if (prototype !== null) setSandboxPrototype(result, prototype, budget);
  if (match.groups !== undefined) setSandboxPrototype(match.groups, null, budget);
  if (match.indicesGroups !== undefined) setSandboxPrototype(match.indicesGroups, null, budget);
  Object.assign(result, { index: match.index, input, groups: match.groups });
  if (match.indices !== undefined) {
    if (prototype !== null) {
      setSandboxPrototype(match.indices, prototype, budget);
      for (const indices of match.indices) {
        if (indices !== undefined) setSandboxPrototype(indices, prototype, budget);
      }
    }
    Object.assign(match.indices, { groups: match.indicesGroups });
    Object.assign(result, { indices: match.indices });
  }
  return result;
}
