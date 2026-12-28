import type {PropertyOperationState} from "./property-operation-state.js";
import type {Budget} from "./budget.js";
import {convertIntlOption, intlOptionsObject, readIntlProperty, type IntlOptionState} from "./intl-options.js";
import {retainValues} from "./resources.js";
import type {SandboxObject, SandboxValue, SandboxCallContext} from "./values.js";

const NativeDisplayNames = Intl.DisplayNames;
const resolvedOptions = NativeDisplayNames.prototype.resolvedOptions;
const of = NativeDisplayNames.prototype.of;
export type ResolvedDisplayNamesOptions = {
  locale: string;
  style: "long" | "short" | "narrow";
  type: "language" | "region" | "script" | "currency" | "calendar" | "dateTimeField";
  fallback: "code" | "none";
  languageDisplay?: "dialect" | "standard";
};
const states = new WeakMap<object, { native: Intl.DisplayNames; options: ResolvedDisplayNamesOptions }>();

export const displayNamesOptions = [
  ["localeMatcher", ["lookup", "best fit"]],
  ["style", ["long", "short", "narrow"]],
  ["type", ["language", "region", "script", "currency", "calendar", "dateTimeField"]],
  ["fallback", ["code", "none"]],
  ["languageDisplay", ["dialect", "standard"]]
] as const;

export type DisplayNamesOptionsState = {
  phase: string; index: number; options: Record<string, string>;
  input?: SandboxValue; current?: SandboxValue; property?: PropertyOperationState; option?: IntlOptionState;
};

export async function readDisplayNamesOptions(input: SandboxValue, budget: Budget, context: SandboxCallContext | undefined,
  state: DisplayNamesOptionsState): Promise<Record<string, string>> {
  const release = retainValues(budget, () => [input, state]);
  try {
    if (state.phase === "init") {
      if (input === undefined) throw new TypeError("DisplayNames requires options.");
      state.input = intlOptionsObject(input, budget);
      state.phase = "step";
    }
    while (state.index < displayNamesOptions.length) {
      const [key, type] = displayNamesOptions[state.index];
      if (state.phase === "step") {budget.visitNode(); state.phase = "get";}
      if (state.phase === "get") {
        state.current = await readIntlProperty(state.input, key, budget, context, state.property ??= {phase: "init"});
        delete state.property;
        state.phase = "convert";
      }
      if (key === "type" && state.current === undefined) throw new TypeError("DisplayNames requires a type.");
      if (state.current !== undefined) state.options[key] = await convertIntlOption(state.current, key, type, budget, context,
        undefined, state.option ??= {cursor: 0}) as string;
      delete state.current;
      delete state.option;
      state.index++;
      state.phase = "step";
    }
    return state.options;
  } finally { release(); }
}

export function createSandboxDisplayNames(locales: string | string[], options: Intl.DisplayNamesOptions): SandboxObject {
  const native = new NativeDisplayNames(locales, options);
  const value = Object.create(null) as SandboxObject;
  states.set(value, { native, options: Reflect.apply(resolvedOptions, native, []) });
  return value;
}

export function isSandboxDisplayNames(value: unknown): value is SandboxObject {
  return typeof value === "object" && value !== null && states.has(value);
}

export function displayNamesState(value: unknown) {
  if (!isSandboxDisplayNames(value)) throw new TypeError("Intl.DisplayNames requires a DisplayNames receiver.");
  return states.get(value)!;
}

export function displayName(value: unknown, code: string): string | undefined {
  return Reflect.apply(of, displayNamesState(value).native, [code]);
}
