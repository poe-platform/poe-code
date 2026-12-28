import type {PropertyOperationState} from "./property-operation-state.js";
import type { Budget } from "./budget.js";
import { convertIntlOption, intlOptionsObject, readIntlProperty, type IntlOptionType, type IntlOptionState } from "./intl-options.js";
import { retainValues } from "./resources.js";
import type { SandboxCallContext, SandboxClosure, SandboxObject, SandboxValue } from "./values.js";

const NativeCollator = Intl.Collator;
const nativeResolvedOptions = NativeCollator.prototype.resolvedOptions;
const nativeCompare = Object.getOwnPropertyDescriptor(NativeCollator.prototype, "compare")!.get!;
export type ResolvedCollatorOptions = {
  locale: string;
  usage: "sort" | "search";
  sensitivity: "base" | "accent" | "case" | "variant";
  ignorePunctuation: boolean;
  collation: string;
  numeric: boolean;
  caseFirst: "upper" | "lower" | "false";
};
const states = new WeakMap<object, { options: ResolvedCollatorOptions; native: Intl.Collator; compare?: SandboxClosure }>();
export const collatorOptions: ReadonlyArray<readonly [string, IntlOptionType]> = [
  ["usage", ["sort", "search"]], ["localeMatcher", ["lookup", "best fit"]],
  ["collation", "unicodeType"], ["numeric", "boolean"],
  ["caseFirst", ["upper", "lower", "false"]],
  ["sensitivity", ["base", "accent", "case", "variant"]], ["ignorePunctuation", "boolean"]
];

export type CollatorOptionsState = {
  phase: string; index: number; options: Record<string, string | boolean>;
  input?: SandboxValue; current?: SandboxValue; property?: PropertyOperationState; option?: IntlOptionState;
};

export async function readCollatorOptions(input: SandboxValue, budget: Budget, context?: SandboxCallContext,
  invalid?: (key: string, text: string) => void,
  state: CollatorOptionsState = {phase: "init", index: 0, options: Object.create(null)}): Promise<Record<string, string | boolean>> {
  const release = retainValues(budget, () => [input, state]);
  try {
    if (state.phase === "init") {
      state.input = intlOptionsObject(input, budget);
      state.phase = "step";
    }
    while (state.index < collatorOptions.length) {
      const [key, type] = collatorOptions[state.index];
      if (state.phase === "step") {budget.visitNode(); state.phase = "get";}
      if (state.phase === "get") {
        state.current = await readIntlProperty(state.input, key, budget, context, state.property ??= {phase: "init"});
        delete state.property;
        state.phase = "convert";
      }
      if (state.current !== undefined) state.options[key] = await convertIntlOption(state.current, key, type, budget, context,
        text => { invalid?.(key, text); new NativeCollator([], { [key]: text }); }, state.option ??= {cursor: 0});
      delete state.current;
      delete state.option;
      state.index++;
      state.phase = "step";
    }
    return state.options;
  } finally { release(); }
}

export function createSandboxCollator(locales: string | string[], options: Record<string, string | boolean>): SandboxObject {
  const native = new NativeCollator(locales, options as Intl.CollatorOptions);
  const value = Object.create(null) as SandboxObject;
  states.set(value, { native, options: Reflect.apply(nativeResolvedOptions, native, []) });
  return value;
}

export function isSandboxCollator(value: unknown): value is SandboxObject {
  return typeof value === "object" && value !== null && states.has(value);
}

export function collatorState(value: unknown) {
  if (!isSandboxCollator(value)) throw new TypeError("Intl.Collator requires a Collator receiver.");
  return states.get(value)!;
}

export function compareCollatorStrings(value: unknown, first: string, second: string): number {
  const state = collatorState(value);
  const compare = Reflect.apply(nativeCompare, state.native, []);
  return Reflect.apply(compare, undefined, [first, second]);
}
