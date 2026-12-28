import type { Budget } from "./budget.js";
import { coerceThrownValue, createCapturedException } from "./exceptions.js";
import type { Scope } from "./scope.js";
import type { SandboxClosure, SandboxGenerator, SandboxObject, SandboxValue } from "./values.js";

export type ConstructionState = {
  constructor: SandboxClosure;
  newTarget: SandboxClosure;
  prototype: SandboxObject;
  thisValue: SandboxValue;
  thisScope: Scope | undefined;
  initialized: boolean;
  activeCalls: number;
  fields?: {index: number; scope?: Scope};
};

export const constructionStates = new WeakMap<object, ConstructionState>();

export const constructionFrames = new WeakMap<ConstructionState, SandboxGenerator>();

export function finishClassConstruction(state: ConstructionState, derived: boolean, result: SandboxValue, budget: Budget | undefined, stack: readonly string[] = []): SandboxValue {
  if (typeof result === "object" && result !== null) return result;
  const error = derived && result !== undefined
    ? new TypeError("Derived constructors may only return an object or undefined.")
    : !state.initialized ? new ReferenceError("Must call super constructor before returning from derived constructor.") : undefined;
  // [[Construct]] restores the caller before checking the body completion.
  // Capture here so the callee's exception boundary cannot change its realm.
  if (error !== undefined) throw createCapturedException(
    budget === undefined ? error : coerceThrownValue(error, budget, stack, undefined, true), stack, true
  );
  return state.thisValue;
}
