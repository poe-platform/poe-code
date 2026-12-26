import type { Budget } from "./budget.js";
import type { SandboxClosure, SandboxObject } from "./values.js";

export const generatorMethods = new WeakMap<SandboxClosure, {method: "next" | "return" | "throw"; async: boolean}>();

export const asyncFunctionPrototypes = new WeakMap<Budget, SandboxObject>();

export const generatorPrototypes = new WeakMap<Budget, Map<boolean, {
  functionPrototype: SandboxObject;
  instancePrototype: SandboxObject;
}>>();
