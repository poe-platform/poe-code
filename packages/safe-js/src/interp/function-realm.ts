import type { AsyncEvaluationContext } from "./async.js";
import type { Budget } from "./budget.js";
import { boundFunctionStates } from "./bound-function-state.js";
import { guestProxyStates, requireActiveGuestProxy } from "./guest-proxy.js";
import type { SandboxValue } from "./values.js";

export const intrinsicRealmContexts = new WeakMap<object, AsyncEvaluationContext>();
export const realmScopeIntrinsics = new Set(["eval", "Function", "AsyncFunction", "GeneratorFunction", "AsyncGeneratorFunction"].map(name => JSON.stringify([name])));

export function inheritExecution(context: AsyncEvaluationContext, caller: AsyncEvaluationContext | undefined): AsyncEvaluationContext {
  // Standalone calls can reuse lexical state after its creating run has ended.
  if (caller === undefined) return context.jobs?.executionState === "finished"
    ? {...context, resources: undefined, jobs: undefined, withJob: undefined} : context;
  const finished = caller.jobs?.executionState === "finished";
  return {...context,
    resources: finished ? undefined : caller.resources, jobs: finished ? undefined : caller.jobs,
    withJob: finished ? undefined : caller.withJob,
    budget: context.budget.forExecution(caller.budget),
    compilation: caller.compilation, signal: caller.signal, assertActive: caller.assertActive,
    stats: caller.stats, onYield: caller.onYield, onSuspend: caller.onSuspend,
    onAwaitReady: caller.onAwaitReady, shouldCheckpoint: caller.shouldCheckpoint,
    captureReplayState: caller.captureReplayState
  };
}

export const functionRealms = new WeakMap<object, Map<string, object>>();
export const activeFunctionRealmPrototypes = new WeakMap<Budget, Map<string, object>>();
// Restored intrinsic-only realms need no evaluation scope, but still own errors.
export const functionRealmBudgets = new WeakMap<object, Budget>();

export function registerFunctionRealm(value: object, budget: Budget): void {
  if (functionRealms.has(value)) return;
  let prototypes = activeFunctionRealmPrototypes.get(budget.realm);
  if (prototypes === undefined) activeFunctionRealmPrototypes.set(budget.realm, prototypes = new Map());
  functionRealmBudgets.set(prototypes, budget.realm);
  functionRealms.set(value, prototypes);
}

export function registerRealmPrototype(budget: Budget, name: string, prototype: object): void {
  let prototypes = activeFunctionRealmPrototypes.get(budget.realm);
  if (prototypes === undefined) activeFunctionRealmPrototypes.set(budget.realm, prototypes = new Map());
  if (!prototypes.has(name)) prototypes.set(name, prototype);
}

// Realm identity is internal: neither mutable global bindings nor the visible
// function prototype chain can identify it. Each function retains its original
// prototype table even after the budget starts another realm.
export function getFunctionRealm(target: SandboxValue): Map<string, object> | undefined {
  if (typeof target === "object" && target !== null) {
    const realm = functionRealms.get(target);
    if (realm !== undefined) return realm;
  }
  const visited = new WeakSet<object>();
  while (typeof target === "object" && target !== null) {
    if (visited.has(target)) throw new TypeError("Cyclic function realm target.");
    visited.add(target);
    const realm = functionRealms.get(target);
    if (realm !== undefined) return realm;
    const bound = boundFunctionStates.get(target);
    if (bound !== undefined) { target = bound.target; continue; }
    if (guestProxyStates.has(target)) { target = requireActiveGuestProxy(target).target; continue; }
    break;
  }
  return undefined;
}

export function getFunctionRealmPrototype<T extends object | null | undefined>(
  target: SandboxValue, name: string, fallback: T
): T {
  return (getFunctionRealm(target)?.get(name) ?? fallback) as T;
}
