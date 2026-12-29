import type { Budget } from "../budget.js";
import { generatorMethods, generatorPrototypes } from "../generator-prototypes.js";
import { registerBuiltinIdentities, resolveIntrinsicIdentity } from "../intrinsics.js";
import { callGeneratorMethod } from "../methods/generator.js";
import { createIntrinsicObject, getSandboxPrototype, registerIntrinsicFunction, registerIntrinsicObject, setSandboxPrototype } from "../object-model.js";
import { createSandboxClosure, type SandboxObject } from "../values.js";
import { installAsyncIteratorDispose } from "./async-iterator-dispose.js";

export function createGeneratorPrototypes(realmBudget: Budget, disposalIntrinsics: SandboxObject): void {
  const asyncIteratorPrototype: SandboxObject = createIntrinsicObject();
  const asyncIterator = createSandboxClosure({ guest: true, sandbox: true,
    name: "[Symbol.asyncIterator]", length: 0, call: (_args, context) => context?.thisValue });
  Object.defineProperty(asyncIteratorPrototype, Symbol.asyncIterator, {
    value: asyncIterator, writable: true, configurable: true
  });
  setSandboxPrototype(asyncIteratorPrototype, getSandboxPrototype(Object.create(null), realmBudget));
  installAsyncIteratorDispose(asyncIteratorPrototype, realmBudget, disposalIntrinsics);
  registerBuiltinIdentities(realmBudget, { "%AsyncIteratorPrototype%": asyncIteratorPrototype });
  registerIntrinsicObject(realmBudget, asyncIteratorPrototype);
  registerIntrinsicFunction(realmBudget, asyncIterator);

  const state = new Map<boolean, { functionPrototype: SandboxObject; instancePrototype: SandboxObject }>();
  for (const async of [false, true]) {
    const tag = async ? "AsyncGenerator" : "Generator";
    const functionPrototype: SandboxObject = createIntrinsicObject();
    const instancePrototype: SandboxObject = createIntrinsicObject();
    setSandboxPrototype(functionPrototype, resolveIntrinsicIdentity(realmBudget, JSON.stringify(["%FunctionPrototype%"])));
    setSandboxPrototype(instancePrototype, async ? asyncIteratorPrototype
      : resolveIntrinsicIdentity(realmBudget, JSON.stringify(["%IteratorPrototype%"])));
    Object.defineProperties(functionPrototype, {
      prototype: { value: instancePrototype, configurable: true },
      // Do not expose native dynamic-source constructors through this graph.
      constructor: { value: undefined, configurable: true },
      [Symbol.toStringTag]: { value: `${tag}Function`, configurable: true }
    });
    Object.defineProperties(instancePrototype, {
      constructor: { value: functionPrototype, configurable: true },
      [Symbol.toStringTag]: { value: tag, configurable: true }
    });
    for (const method of ["next", "return", "throw"] as const) {
      const closure = createSandboxClosure({ guest: true, sandbox: true, name: method, length: 1,
          call: ([value], context) => {
            const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
            return callGeneratorMethod(context?.thisValue, method, value, budget, context, async);
          }
      });
      generatorMethods.set(closure, {method, async});
      Object.defineProperty(instancePrototype, method, {value: closure, writable: true, configurable: true});
    }
    registerBuiltinIdentities(realmBudget, {
      [`%${tag}Prototype%`]: instancePrototype,
      [`%${tag}FunctionPrototype%`]: functionPrototype
    });
    registerIntrinsicObject(realmBudget, functionPrototype);
    registerIntrinsicObject(realmBudget, instancePrototype);
    state.set(async, { functionPrototype, instancePrototype });
  }
  generatorPrototypes.set(realmBudget.realm, state);
}
