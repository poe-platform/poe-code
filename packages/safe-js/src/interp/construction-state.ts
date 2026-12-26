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
};

export const constructionStates = new WeakMap<object, ConstructionState>();

export const constructionFrames = new WeakMap<ConstructionState, SandboxGenerator>();

export function finishClassConstruction(state: ConstructionState, derived: boolean, result: SandboxValue): SandboxValue {
  if (typeof result === "object" && result !== null) return result;
  if (derived && result !== undefined) throw new TypeError("Derived constructors may only return an object or undefined.");
  if (!state.initialized) throw new ReferenceError("Must call super constructor before returning from derived constructor.");
  return state.thisValue;
}
