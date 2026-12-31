import { reflectionMethods, type ReflectionOperation } from "./reflection-frame.js";
import { isFatalSandboxError, resumableBudgetErrors, type Budget } from "./budget.js";
import { canonicalizeLocaleTag, isSandboxLocale, localeTag } from "./intl-locale.js";
import { createSandboxBox } from "./boxed.js";
import { sandboxHasProperty } from "./guest-proxy-has.js";
import { getSandboxPropertyDescriptor, setSandboxPrototype } from "./object-model.js";
import { readPropertyDescriptor } from "./accessors.js";
import { retainValues } from "./resources.js";
import type {PropertyOperationState} from "./property-operation-state.js";
import { objectToPrimitive, sandboxNumber, sandboxString, type PrimitiveConversionState } from "./string-coercion.js";
import { allocateIntrinsicData, createSandboxClosure, allocateProducedSandboxValue, type SandboxCallContext, type SandboxObject, type SandboxValue } from "./values.js";

const canonicalLocales = Intl.getCanonicalLocales;
export type IntlOptionType = readonly string[] | "boolean" | "unicodeType";

export function readIntlProperty(value: SandboxValue, key: string, budget: Budget, context?: SandboxCallContext, progress?: PropertyOperationState): SandboxValue | Promise<SandboxValue> {
  // Saved callers charge the read before entering the property operation.
  if (progress === undefined) budget.visitNode();
  if (context?.getProperty !== undefined) return context.getProperty(value, key, context.sourceReference, progress);
  const descriptor = getSandboxPropertyDescriptor(value, key, budget);
  return descriptor === undefined ? undefined : readPropertyDescriptor(descriptor, value, context);
}

export function intlOptionsObject(value: SandboxValue, budget: Budget): SandboxValue {
  if (value === undefined) {
    const options = Object.create(null) as SandboxObject;
    setSandboxPrototype(options, null);
    return options;
  }
  if (value === null) throw new TypeError("Cannot convert null to an object.");
  if (typeof value === "object") return value;
  const box = createSandboxBox(value);
  allocateProducedSandboxValue(box, budget);
  return box;
}

export type LocaleListState = {
  phase: string;
  locales: string[];
  list?: SandboxValue;
  length: number;
  index: number;
  cursor: number;
  current?: SandboxValue;
  tag?: string;
  canonical?: string;
  found?: boolean;
  property?: PropertyOperationState;
  conversion?: PrimitiveConversionState;
};

export async function canonicalizeGuestLocales(input: SandboxValue, budget: Budget, context?: SandboxCallContext,
  state: LocaleListState = {phase: "init", locales: [], length: 0, index: 0, cursor: 0}): Promise<string[]> {
  if (input === undefined) return state.locales;
  if (input === null) return Reflect.apply(canonicalLocales, Intl, [input]);
  const release = retainValues(budget, () => [state]);
  try {
    if (state.phase === "init") {
      state.list = typeof input === "string" || isSandboxLocale(input) ? [input] : intlOptionsObject(input, budget);
      state.phase = "length-step";
    }
    if (state.phase === "length-step") {
      budget.visitNode();
      state.phase = "length-get";
    }
    if (state.phase === "length-get") {
      state.current = await readIntlProperty(state.list, "length", budget, context, state.property ??= {phase: "init"});
      delete state.property;
      state.phase = "length-convert";
    }
    if (state.phase === "length-convert") {
      const count = await sandboxNumber(state.current, budget, context, false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
      state.length = Number.isNaN(count) || count <= 0 ? 0 : Math.min(Math.floor(count), Number.MAX_SAFE_INTEGER);
      delete state.current;
      delete state.conversion;
      state.phase = "step";
    }
    while (state.index < state.length) {
      const key = String(state.index);
      if (state.phase === "step") {
        budget.visitNode();
        state.phase = "has";
      }
      if (state.phase === "has") {
        const present = await sandboxHasProperty(state.list, key, budget, context, state.property ??= {phase: "init"});
        delete state.property;
        if (!present) {state.index++; state.phase = "step"; continue;}
        state.phase = "value-step";
      }
      if (state.phase === "value-step") {
        budget.visitNode();
        state.phase = "value";
      }
      if (state.phase === "value") {
        state.current = await readIntlProperty(state.list, key, budget, context, state.property ??= {phase: "init"});
        delete state.property;
        state.phase = "convert";
      }
      if (state.phase === "convert") {
        const value = state.current;
        if (typeof value !== "string" && (typeof value !== "object" || value === null))
          return Reflect.apply(canonicalLocales, Intl, [[value]]);
        if (isSandboxLocale(value)) {
          state.tag = localeTag(value);
          delete state.current;
          state.phase = "tag";
        } else {
          state.current = value !== null && typeof value === "object"
            ? await objectToPrimitive(value, budget, context, new Set(), "string", false,
              state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : value;
          delete state.conversion;
          state.phase = "tag-string";
        }
      }
      if (state.phase === "tag-string") {
        try { state.tag = sandboxString(state.current, budget, context) as string; }
        catch (error) {
          const owner = context?.reflectionFrame?.state as {locales?: LocaleListState} | undefined;
          if ((context?.reflectionFrame?.state === state || owner?.locales === state) && isFatalSandboxError(error) && error.budget === "stringLength")
            resumableBudgetErrors.add(error);
          throw error;
        }
        delete state.current;
        state.phase = "tag";
      }
      if (state.phase === "tag") {
        while (state.cursor < state.tag!.length) {budget.visitNode(); state.cursor++;}
        state.canonical = canonicalizeLocaleTag(state.tag!);
        delete state.tag;
        state.cursor = 0;
        state.found = false;
        state.phase = "scan";
      }
      while (state.cursor < state.locales.length) {
        budget.visitNode();
        if (state.locales[state.cursor++] === state.canonical) state.found = true;
      }
      if (!state.found) {
        try {state.locales.push(budget.allocateString(state.canonical!));}
        catch (error) {
          const owner = context?.reflectionFrame?.state as {locales?: LocaleListState} | undefined;
          if ((context?.reflectionFrame?.state === state || owner?.locales === state) && isFatalSandboxError(error) && error.budget === "stringLength")
            resumableBudgetErrors.add(error);
          throw error;
        }
      }
      delete state.canonical;
      delete state.found;
      state.cursor = 0;
      state.index++;
      state.phase = "step";
    }
    return state.locales;
  } finally { release(); }
}

export type IntlOptionState = {primitive?: SandboxValue; text?: string; cursor: number; conversion?: PrimitiveConversionState};

export async function convertIntlOption(value: SandboxValue, key: string, type: IntlOptionType | undefined, budget: Budget, context?: SandboxCallContext, invalid?: (text: string) => void, state: IntlOptionState = {cursor: 0}): Promise<string | boolean> {
  if (type === "boolean") return Boolean(value);
  if (state.text === undefined) {
    if (!Object.hasOwn(state, "primitive")) {
      state.primitive = value !== null && typeof value === "object"
        ? await objectToPrimitive(value, budget, context, new Set(), "string", false,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : value;
      delete state.conversion;
    }
    try { state.text = sandboxString(state.primitive, budget, context) as string; }
    catch (error) {
      const owner = context?.reflectionFrame?.state as {
        option?: IntlOptionState; tag?: {option?: IntlOptionState};
        options?: {option?: IntlOptionState; digits?: {option?: IntlOptionState}};
      } | undefined;
      if ((owner?.option === state || owner?.tag?.option === state || owner?.options?.option === state ||
          owner?.options?.digits?.option === state) && isFatalSandboxError(error) && error.budget === "stringLength")
        resumableBudgetErrors.add(error);
      throw error;
    }
    delete state.primitive;
  }
  const text = state.text;
  while (state.cursor < text.length) {budget.visitNode(); state.cursor++;}
  if (type === undefined) return text;
  if (type === "unicodeType") {
    const valid = text.split("-").every(part => part.length >= 3 && part.length <= 8 &&
      [...part].every(char => char >= "a" && char <= "z" || char >= "A" && char <= "Z" || char >= "0" && char <= "9"));
    if (valid) return text;
  } else if (type.includes(text)) return text;
  // A consumer can preserve its native diagnostic using only the converted primitive.
  invalid?.(text);
  throw new RangeError(`Invalid ${key} option.`);
}

export function createIntlResolvedOptions(realmBudget: Budget, operation: ReflectionOperation, resolve: (receiver: SandboxValue) => SandboxObject) {
  const closure = createSandboxClosure({
    guest: true, sandbox: true, name: "resolvedOptions", length: 0,
    call: (_args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const frame = context?.reflectionFrame;
      const state = (frame?.state ?? {result: resolve(context?.thisValue)}) as {result: SandboxObject};
      if (frame !== undefined) frame.state = state;
      const release = retainValues(budget, () => [state]);
      try {return allocateIntrinsicData(state.result, budget);}
      catch (error) {
        if (frame !== undefined && isFatalSandboxError(error) && (error.budget === "stringLength" || error.budget === "arrayLength"))
          resumableBudgetErrors.add(error);
        throw error;
      } finally {release();}
    }
  });
  reflectionMethods.set(closure, operation);
  return closure;
}

export function createIntlSupportedLocalesOf(realmBudget: Budget, operation: ReflectionOperation, native: (locales: string[], options: {localeMatcher?: "lookup" | "best fit"}) => string[]) {
  const closure = createSandboxClosure({
    guest: true, sandbox: true, name: "supportedLocalesOf", length: 1,
    call: async ([input, options], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const frame = context?.reflectionFrame;
      const state = (frame?.state ?? {phase: "locales", locales: {phase: "init", locales: [], length: 0, index: 0, cursor: 0}}) as {
        phase: string; locales?: LocaleListState; source?: SandboxValue; current?: SandboxValue;
        property?: PropertyOperationState; option?: IntlOptionState; result?: string[];
      };
      if (frame !== undefined) frame.state = state;
      const release = retainValues(budget, () => [state]);
      try {
        if (state.phase === "locales") {
          await canonicalizeGuestLocales(input, budget, context, state.locales);
          state.phase = "options";
        }
        if (state.phase === "options") {
          state.source = intlOptionsObject(options, budget);
          state.phase = "step";
        }
        if (state.phase === "step") {budget.visitNode(); state.phase = "get";}
        if (state.phase === "get") {
          state.current = await readIntlProperty(state.source, "localeMatcher", budget, context, state.property ??= {phase: "init"});
          delete state.property;
          state.phase = "convert";
        }
        if (state.phase === "convert") {
          const matcher = state.current === undefined ? undefined : await convertIntlOption(state.current, "localeMatcher", ["lookup", "best fit"], budget, context, undefined,
            state.option ??= {cursor: 0});
          state.result = state.locales!.locales.filter(locale => native([locale], {localeMatcher: matcher as "lookup" | "best fit" | undefined}).length > 0);
          state.phase = "result";
          delete state.locales; delete state.source; delete state.current; delete state.option;
        }
        try {return allocateIntrinsicData(state.result!, budget);}
        catch (error) {
          if (frame !== undefined && isFatalSandboxError(error) && (error.budget === "stringLength" || error.budget === "arrayLength"))
            resumableBudgetErrors.add(error);
          throw error;
        }
      } finally { release(); }
    }
  });
  reflectionMethods.set(closure, operation);
  return closure;
}
