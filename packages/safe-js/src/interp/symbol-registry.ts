import type { Budget } from "./budget.js";
import type { SandboxClosure, SandboxMap } from "./values.js";

export const symbolRegistries = new WeakMap<Budget, { map?: SandboxMap }>();

export function getSymbolRegistry(budget: Budget): { map?: SandboxMap } {
  let registry = symbolRegistries.get(budget.realm);
  if (registry === undefined) symbolRegistries.set(budget.realm, registry = {});
  return registry;
}

// Original intrinsic aliases keep their registry even after property replacement.
export const symbolRegistryOrigins = new WeakMap<SandboxClosure, SandboxMap>();
export const symbolRegistryMaps = new WeakMap<object, Map<string, symbol>>();
