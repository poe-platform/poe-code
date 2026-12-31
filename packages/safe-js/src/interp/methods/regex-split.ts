import type {PropertyOperationState} from "../property-operation-state.js";
import type {PrimitiveConversionState} from "../string-coercion.js";
import { isFatalSandboxError, resumableBudgetErrors, type Budget } from "../budget.js";
import { type SandboxCallContext, type SandboxClosure, type SandboxValue, isSandboxClosure } from "../values.js";
import { getSandboxPropertyDescriptor, getSandboxPrototype, setSandboxPrototype } from "../object-model.js";
import { readPropertyDescriptor } from "../accessors.js";
import { invokeBuiltinClosure } from "../builtin-call.js";
import { setSandboxProperty } from "../interpreter.js";
import { objectToPrimitive, sandboxNumber } from "../string-coercion.js";
import { advanceStringIndex, normalizeLastIndex } from "../regex/engine.js";
import { retainValues } from "../resources.js";
import { regexExec, type RegexExecState } from "./regex.js";

type RegexSplitState = {
  phase: "input" | "input-admit" | "constructor" | "species" | "flags" | "flags-string" | "flags-admit" | "construct" | "limit" | "empty" | "loop" | "set" | "exec" | "cursor" | "cursor-number" | "segment" | "length" | "length-number" | "capture" | "capture-read" | "capture-admit" | "advance";
  property: PropertyOperationState; conversion?: PrimitiveConversionState; exec?: RegexExecState;
  string?: string; species?: SandboxValue; field?: SandboxValue; flags?: string; matcher?: SandboxValue;
  match?: SandboxValue; result: SandboxValue[]; unicode?: boolean; maximum?: number;
  index: number; end: number; capture: number; length?: number; next?: number;
};

export async function regexSplit(target: SandboxValue, input: SandboxValue, limit: SandboxValue,
  constructor: SandboxClosure, budget: Budget, context?: SandboxCallContext): Promise<SandboxValue[]> {
  budget = budget.forExecution(context?.execution?.budget ?? budget);
  if (target === null || typeof target !== "object") throw new TypeError("RegExp split requires an object receiver.");
  const frame = context?.reflectionFrame?.operation === "RegExp.split" ? context.reflectionFrame : undefined;
  const state: RegexSplitState = frame?.state as unknown as RegexSplitState | undefined
    ?? {phase: "input", property: {phase: "init"}, result: [], index: 0, end: 0, capture: 1};
  if (frame?.state === undefined) {
    const prototype = getSandboxPrototype(state.result, budget);
    if (prototype !== null) setSandboxPrototype(state.result, prototype, budget);
    if (frame !== undefined) frame.state = state as unknown as SandboxValue;
  }
  const release = retainValues(budget, () => [target, state.phase === "input" ? input : undefined,
    state.maximum === undefined ? limit : undefined, state.string, state.species, state.field, state.flags,
    state.matcher, state.match, state.result, state.conversion?.hook]);
  const read = async (value: SandboxValue, key: PropertyKey) => {
    const descriptor = context?.getProperty === undefined ? getSandboxPropertyDescriptor(value, key, budget) : undefined;
    const result = await (context?.getProperty !== undefined
      ? context.getProperty(value, key, context.sourceReference, state.property)
      : descriptor === undefined ? undefined : readPropertyDescriptor(descriptor, value, context));
    state.property = {phase: "init"}; return result;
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
  const append = (value: SandboxValue) => {
    budget.allocateArrayLength(state.result.length + 1); state.result.push(value);
  };
  try {
    if (state.phase === "input") {
      state.string = await string(input); delete state.conversion; state.phase = "input-admit";
    }
    if (state.phase === "input-admit") {
      budget.allocateString(state.string!); state.phase = "constructor";
    }
    if (state.phase === "constructor") {
      state.field = await read(target, "constructor"); state.species = constructor; state.phase = "species";
    }
    if (state.phase === "species") {
      if (state.field !== undefined) {
        if (state.field === null || typeof state.field !== "object") throw new TypeError("Invalid RegExp species constructor.");
        state.species = await read(state.field, Symbol.species);
        if (state.species === null || state.species === undefined) state.species = constructor;
      }
      delete state.field;
      if (!isSandboxClosure(state.species) || state.species.construct === undefined) throw new TypeError("RegExp species must be a constructor.");
      state.phase = "flags";
    }
    if (state.phase === "flags") {state.field = await read(target, "flags"); state.phase = "flags-string";}
    if (state.phase === "flags-string") {
      state.flags = await string(state.field); delete state.field; delete state.conversion;
      state.phase = "flags-admit";
    }
    if (state.phase === "flags-admit") {
      budget.allocateString(state.flags!);
      state.unicode = state.flags!.includes("u") || state.flags!.includes("v");
      if (!state.flags!.includes("y")) state.flags = budget.allocateString(state.flags + "y");
      state.phase = "construct";
    }
    if (state.phase === "construct") {
      state.matcher = await invokeBuiltinClosure(state.species as SandboxClosure, [target, state.flags], budget, context, undefined, true);
      state.phase = "limit";
    }
    if (state.phase === "limit") {
      state.maximum = limit === undefined ? 2 ** 32 - 1 : (await number(limit)) >>> 0;
      delete state.conversion;
      if (state.maximum === 0) return state.result;
      state.phase = state.string!.length === 0 ? "empty" : "loop";
    }
    const value = state.string!;
    if (state.phase === "empty") {
      state.match = await regexExec(state.matcher, value, budget, context, state.exec ??= {phase: "read", property: {phase: "init"}});
      if (state.match === null) append(value);
      return state.result;
    }
    while (true) {
      if (state.phase === "loop") {
        if (state.index >= value.length) {append(budget.allocateString(value.slice(state.end))); return state.result;}
        budget.visitNode(); delete state.match; state.phase = "set";
      }
      if (state.phase === "set") {
        await setSandboxProperty(state.matcher, "lastIndex", state.index, budget, true, context, true, state.property);
        state.property = {phase: "init"}; state.phase = "exec";
      }
      if (state.phase === "exec") {
        state.match = await regexExec(state.matcher, value, budget, context, state.exec ??= {phase: "read", property: {phase: "init"}});
        delete state.exec; state.phase = state.match === null ? "advance" : "cursor";
      }
      if (state.phase === "cursor") {state.field = await read(state.matcher, "lastIndex"); state.phase = "cursor-number";}
      if (state.phase === "cursor-number") {
        state.next = Math.min(normalizeLastIndex(await number(state.field)), value.length);
        delete state.field; delete state.conversion;
        state.phase = state.next === state.end ? "advance" : "segment";
      }
      if (state.phase === "segment") {
        append(budget.allocateString(value.slice(state.end, state.index)));
        if (state.result.length === state.maximum) return state.result;
        state.end = state.next!; delete state.next; state.phase = "length";
      }
      if (state.phase === "length") {state.field = await read(state.match, "length"); state.phase = "length-number";}
      if (state.phase === "length-number") {
        state.length = normalizeLastIndex(await number(state.field)); delete state.field; delete state.conversion;
        state.capture = 1; state.phase = "capture";
      }
      if (state.phase === "capture" || state.phase === "capture-read" || state.phase === "capture-admit") {
        for (; state.capture < state.length!; state.capture++) {
          if (state.phase === "capture") {budget.visitNode(); state.phase = "capture-read";}
          if (state.phase === "capture-read") {state.field = await read(state.match, String(state.capture)); state.phase = "capture-admit";}
          append(state.field); delete state.field; state.phase = "capture";
          if (state.result.length === state.maximum) return state.result;
        }
        state.index = state.end; state.phase = "loop";
      }
      if (state.phase === "advance") {
        delete state.next; state.index = advanceStringIndex(value, state.index, state.unicode!); state.phase = "loop";
      }
    }
  } catch (error) {
    if (frame !== undefined && isFatalSandboxError(error) && (error.budget === "stringLength" || error.budget === "arrayLength") &&
        ["input-admit", "flags-admit", "loop", "segment", "capture-admit"].includes(state.phase)) resumableBudgetErrors.add(error);
    throw error;
  } finally { release(); }
}
