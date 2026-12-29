import {reflectionMethods} from "../reflection-frame.js";
import type {PropertyOperationState} from "../property-operation-state.js";
import type {PrimitiveConversionState} from "../string-coercion.js";
import type { Budget } from "../budget.js";
import { isSandboxRegExpIterator, regexpIteratorState, type SandboxRegExpIterator } from "../regexp-iterator.js";
import { createSandboxClosure, isSandboxRegex, type SandboxCallContext, type SandboxValue } from "../values.js";
import { executeRegex, regexExec, toMatchArray, type RegexExecState } from "./regex.js";
import { getSandboxPropertyDescriptor } from "../object-model.js";
import { readPropertyDescriptor } from "../accessors.js";
import { setSandboxProperty } from "../interpreter.js";
import { sandboxNumber, sandboxString } from "../string-coercion.js";
import { advanceStringIndex, normalizeLastIndex } from "../regex/engine.js";
import { retainValues } from "../resources.js";
import { createIteratorResult } from "../iterator-result.js";

export function nextRegExpIterator(
  iterator: SandboxRegExpIterator,
  budget?: Budget
): { value: SandboxValue; done: boolean } {
  const state = regexpIteratorState(iterator);
  budget?.visitNode();
  if (state.exhausted) return createIteratorResult(undefined, true, budget);
  const matcher = state.matcher!;
  if (!isSandboxRegex(matcher)) throw new TypeError("Custom RegExp iterator execution requires a sandbox context.");
  const input = state.input!;
  const match = executeRegex(matcher, input, Number(matcher.lastIndex), budget);
  if (match === null || !(state.global ?? matcher.flags.includes("g"))) {
    state.exhausted = true;
    state.matcher = undefined;
    state.input = undefined;
  }
  if (match === null) return createIteratorResult(undefined, true, budget);
  if (!state.exhausted && match.text.length === 0) {
    const index = Number(matcher.lastIndex);
    const unicode = state.unicode ?? (matcher.flags.includes("u") || matcher.flags.includes("v"));
    const codePoint = input.codePointAt(index);
    matcher.lastIndex = index + (unicode && codePoint !== undefined && codePoint > 0xffff ? 2 : 1);
  }
  return createIteratorResult(toMatchArray(match, input, budget), false, budget);
}

type RegExpIteratorProgress = {
  phase: "exec" | "match" | "match-string" | "cursor" | "cursor-number" | "advance" | "result";
  matcher: SandboxValue; input: string; property: PropertyOperationState;
  exec?: RegexExecState; conversion?: PrimitiveConversionState;
  result?: SandboxValue; field?: SandboxValue; position?: number;
};

export async function nextObservableRegExpIterator(iterator: SandboxRegExpIterator, budget: Budget, context: SandboxCallContext): Promise<{ value: SandboxValue; done: boolean }> {
  const state = regexpIteratorState(iterator);
  const frame = context.reflectionFrame?.operation === "RegExpIterator.next" ? context.reflectionFrame : undefined;
  const restored = frame?.state as unknown as RegExpIteratorProgress | undefined;
  if (restored === undefined && state.exhausted) return createIteratorResult(undefined, true, budget);
  const progress: RegExpIteratorProgress = restored ?? {phase: "exec", matcher: state.matcher, input: state.input!, property: {phase: "init"}};
  if (frame !== undefined) frame.state = progress as unknown as SandboxValue;
  const {matcher, input} = progress;
  const release = retainValues(budget, () => [iterator, matcher, input, progress.result, progress.field, progress.conversion?.hook]);
  const read = async (value: SandboxValue, key: PropertyKey) => {
    const descriptor = context.getProperty === undefined ? getSandboxPropertyDescriptor(value, key, budget) : undefined;
    const result = await (context.getProperty !== undefined
      ? context.getProperty(value, key, context.sourceReference, progress.property)
      : descriptor === undefined ? undefined : readPropertyDescriptor(descriptor, value, context));
    progress.property = {phase: "init"}; return result;
  };
  try {
    if (progress.phase === "exec") {
      if (progress.exec === undefined) budget.visitNode();
      progress.result = await regexExec(matcher, input, budget, context, progress.exec ??= {phase: "read", property: {phase: "init"}});
      delete progress.exec;
      const global = state.global ?? (isSandboxRegex(matcher) && matcher.flags.includes("g"));
      if (progress.result === null || !global) {
        state.exhausted = true; state.matcher = undefined; state.input = undefined;
        return createIteratorResult(progress.result === null ? undefined : progress.result, progress.result === null, budget);
      }
      progress.phase = "match";
    }
    if (progress.phase === "match") {progress.field = await read(progress.result, "0"); progress.phase = "match-string";}
    if (progress.phase === "match-string") {
      const text = await sandboxString(progress.field, budget, context, undefined,
        progress.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
      delete progress.field; delete progress.conversion; progress.phase = text.length === 0 ? "cursor" : "result";
    }
    if (progress.phase === "cursor") {progress.field = await read(matcher, "lastIndex"); progress.phase = "cursor-number";}
    if (progress.phase === "cursor-number") {
      const index = normalizeLastIndex(await sandboxNumber(progress.field, budget, context, false,
        progress.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}));
      const unicode = state.unicode ?? (isSandboxRegex(matcher) && (matcher.flags.includes("u") || matcher.flags.includes("v")));
      progress.position = advanceStringIndex(input, index, unicode);
      delete progress.field; delete progress.conversion; progress.phase = "advance";
    }
    if (progress.phase === "advance")
      await setSandboxProperty(matcher, "lastIndex", progress.position!, budget, true, context, true, progress.property);
    return createIteratorResult(progress.result, false, budget);
  } finally { release(); }
}

export function getRegExpIteratorMember(property: PropertyKey, realmBudget: Budget): SandboxValue {
  if (property === Symbol.toStringTag) return "RegExp String Iterator";
  if (property === Symbol.iterator) return createSandboxClosure({
    sandbox: true,
    name: "[Symbol.iterator]",
    call: (_args, context) => context?.thisValue
  });
  if (property !== "next") return undefined;
  const next = createSandboxClosure({
    guest: true,
    sandbox: true,
    name: "next",
    length: 0,
    call: (_args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const receiver = context?.thisValue;
      if (!isSandboxRegExpIterator(receiver))
        throw new TypeError("RegExp string iterator next requires a matching receiver.");
      return context === undefined ? nextRegExpIterator(receiver, budget) : nextObservableRegExpIterator(receiver, budget, context);
    }
  });
  reflectionMethods.set(next, "RegExpIterator.next");
  return next;
}
