import type { SandboxObject, SandboxValue } from "./values.js";
import type { Budget } from "./budget.js";
import { setSandboxPrototype } from "./object-model.js";

export const regexpIteratorPrototypes = new WeakMap<Budget, SandboxObject>();

declare const regexpIteratorBrand: unique symbol;
export type SandboxRegExpIterator = { readonly [regexpIteratorBrand]: true };
export type RegExpIteratorState = {
  matcher: SandboxValue;
  input: string | undefined;
  exhausted: boolean;
  global?: boolean;
  unicode?: boolean;
};
const states = new WeakMap<object, RegExpIteratorState>();

export function isSandboxRegExpIterator(value: unknown): value is SandboxRegExpIterator {
  return typeof value === "object" && value !== null && states.has(value);
}

export function restoreSandboxRegExpIterator(
  state: RegExpIteratorState,
  target = Object.create(null) as SandboxRegExpIterator,
  budget?: Budget,
  progress?: {value?: SandboxValue; depth?: number}
): SandboxRegExpIterator {
  if ((state.global !== undefined || state.unicode !== undefined) &&
      (typeof state.global !== "boolean" || typeof state.unicode !== "boolean"))
    throw new TypeError("Invalid RegExp iterator modes.");
  if (state.matcher !== undefined && (state.matcher === null || typeof state.matcher !== "object"))
    throw new TypeError("Invalid RegExp iterator matcher.");
  if (!state.exhausted && (state.matcher === undefined || state.input === undefined))
    throw new TypeError("A live RegExp iterator requires its matcher and input.");
  states.set(target, state.exhausted
    ? { ...state, matcher: undefined, input: undefined, exhausted: true }
    : { ...state });
  const prototype = budget === undefined ? undefined : regexpIteratorPrototypes.get(budget.realm);
  if (prototype !== undefined) setSandboxPrototype(target, prototype, budget, true, progress);
  return target;
}

export function regexpIteratorState(value: SandboxRegExpIterator): RegExpIteratorState {
  const state = states.get(value);
  if (state === undefined) throw new TypeError("Expected a RegExp string iterator.");
  return state;
}
