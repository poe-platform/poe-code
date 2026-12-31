import {isFatalSandboxError, resumableBudgetErrors, type Budget} from "../budget.js";
import {reflectionMethods} from "../reflection-frame.js";
import { sandboxString } from "../string-coercion.js";
import { createSandboxClosure, createSandboxMap } from "../values.js";
import { wellKnownSymbols } from "../symbols.js";
import { primitiveReceiver } from "../boxed.js";
import { createIntrinsicObject, installBoxedPrototype, materializeFunctionProperties } from "../object-model.js";
import { accessorAdapter } from "../accessors.js";
import { getSymbolRegistry, symbolRegistryMaps, symbolRegistryOrigins } from "../symbol-registry.js";

export function createSymbolGlobal(realmBudget: Budget) {
  const registry = getSymbolRegistry(realmBudget).map ??= createSandboxMap();
  const entries = registry.entries as Map<string, symbol>;
  symbolRegistryMaps.set(registry, entries);
  const prototype = createIntrinsicObject();
  const valueOf = createSandboxClosure({
    sandbox: true,
    name: "valueOf",
    length: 0,
    call: (_args, context) => primitiveReceiver(context?.thisValue, "symbol")
  });
  Object.defineProperties(prototype, {
    valueOf: { value: valueOf, writable: true, configurable: true },
    toString: {
      value: createSandboxClosure({
        sandbox: true,
        name: "toString",
        length: 0,
        call: (_args, context) => {
          const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
          const frame = context?.reflectionFrame;
          const saved = frame?.state as {text: string} | undefined;
          const text = saved?.text ?? String(primitiveReceiver(context?.thisValue, "symbol"));
          if (frame !== undefined) frame.state ??= {text};
          try {return budget.allocateString(text);}
          catch (error) {
            if (frame !== undefined && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
            throw error;
          }
        }
      }),
      writable: true,
      configurable: true
    },
    description: {
      get: accessorAdapter(
        createSandboxClosure({
          sandbox: true,
          name: "get description",
          length: 0,
          call: (_args, context) => {
            const value = primitiveReceiver(context?.thisValue, "symbol");
            if (typeof value !== "symbol") throw new TypeError("Expected Symbol receiver");
            return value.description;
          }
        }),
        "get"
      ),
      configurable: true
    }
  });
  reflectionMethods.set(Object.getOwnPropertyDescriptor(prototype, "toString")!.value, "Symbol.toString");
  Object.defineProperty(prototype, Symbol.toPrimitive, {
    value: createSandboxClosure({
      sandbox: true,
      name: "[Symbol.toPrimitive]",
      length: 1,
      call: (_args, context) => primitiveReceiver(context?.thisValue, "symbol")
    }),
    configurable: true
  });
  Object.defineProperty(prototype, Symbol.toStringTag, { value: "Symbol", configurable: true });
  const constructor = createSandboxClosure({
    guest: true,
    sandbox: true,
    name: "Symbol",
    length: 0,
    retainedValues: () => [registry],
    construct: () => { throw new TypeError("Symbol cannot be constructed."); },
    call: async ([description], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      return Symbol(
        description === undefined ? undefined : await sandboxString(description, budget, context)
      );
    }
  });
  const properties = materializeFunctionProperties(constructor);
  Object.defineProperty(properties, "prototype", { value: prototype, writable: false });
  const methods = {
    for: createSandboxClosure({
      sandbox: true,
      name: "for",
      length: 1,
      retainedValues: () => [registry],
      call: async ([key], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const text = await sandboxString(key, budget, context);
        let value = entries.get(text);
        if (value === undefined) {
          value = Symbol(text);
          entries.set(text, value);
        }
        return value;
      }
    }),
    keyFor: createSandboxClosure({
      sandbox: true,
      name: "keyFor",
      length: 1,
      retainedValues: () => [registry],
      call: ([value]) => {
        if (typeof value !== "symbol") throw new TypeError("Symbol.keyFor requires a symbol.");
        for (const [key, registered] of entries) if (registered === value) return key;
        return undefined;
      }
    })
  };
  for (const [name, method] of Object.entries(methods)) {
    symbolRegistryOrigins.set(method, registry);
    Object.defineProperty(properties, name, { value: method, writable: true, configurable: true });
  }
  symbolRegistryOrigins.set(constructor, registry);
  for (const [name, value] of Object.entries(wellKnownSymbols)) {
    Object.defineProperty(properties, name, { value });
  }
  Object.defineProperty(prototype, "constructor", {
    value: constructor,
    writable: true,
    configurable: true
  });
  installBoxedPrototype(realmBudget, prototype, constructor, "symbol");
  return constructor;
}
