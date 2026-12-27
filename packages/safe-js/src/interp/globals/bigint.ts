import type { Budget } from "../budget.js";
import { primitiveReceiver } from "../boxed.js";
import { createIntrinsicObject, installBoxedPrototype, materializeFunctionProperties } from "../object-model.js";
import { objectToPrimitive, sandboxNumber, type PrimitiveConversionState } from "../string-coercion.js";
import { createSandboxClosure, type SandboxCallContext, type SandboxValue } from "../values.js";
import { formatNumberLocale } from "../number-locale.js";

export async function sandboxBigInt(value: SandboxValue, budget: Budget, context?: SandboxCallContext, allowNumber = false, progress?: PrimitiveConversionState): Promise<bigint> {
    const primitive = value !== null && typeof value === "object"
      ? await objectToPrimitive(value, budget, context, new Set(), "number", false, progress) : value;
    return budgetedBigInt(primitive, budget, allowNumber);
}

export function budgetedBigInt(primitive: SandboxValue, budget: Budget, allowNumber = false): bigint {
    if (typeof primitive === "bigint") return primitive;
    if (typeof primitive !== "string" && typeof primitive !== "boolean" && !(allowNumber && typeof primitive === "number"))
      throw new TypeError("Cannot convert value to BigInt.");
    const size = typeof primitive === "string" ? primitive.length : 256;
    budget.visitNode(size);
    const allocation = {};
    budget.setRetainedDataUsage(allocation, size);
    try { return BigInt(primitive); }
    finally { budget.setRetainedDataUsage(allocation, 0); }
}

export function createBigIntGlobal(realmBudget: Budget) {
  const constructor = createSandboxClosure({
    guest: true, sandbox: true, name: "BigInt", length: 1,
    construct: () => { throw new TypeError("BigInt cannot be constructed."); },
    call: ([value], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      return sandboxBigInt(value, budget, context, true);
    }
  });
  const prototype = createIntrinsicObject();
  Object.defineProperties(prototype, {
    constructor: { value: constructor, writable: true, configurable: true },
    valueOf: {
      value: createSandboxClosure({ sandbox: true, name: "valueOf", length: 0,
        call: (_args, context) => primitiveReceiver(context?.thisValue, "bigint") }),
      writable: true, configurable: true
    },
    toString: {
      value: createSandboxClosure({ sandbox: true, name: "toString", length: 0,
        call: async ([radix], context) => {
          const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
          const value = primitiveReceiver(context?.thisValue, "bigint") as bigint;
          const base = radix === undefined ? 10 : await sandboxNumber(radix, budget, context);
          const allocation = {};
          const size = value.toString(16).length * 4;
          budget.visitNode(size);
          budget.setRetainedDataUsage(allocation, size);
          try { return budget.allocateString(value.toString(base)); }
          finally { budget.setRetainedDataUsage(allocation, 0); }
        } }),
      writable: true, configurable: true
    },
    toLocaleString: {
      value: createSandboxClosure({ guest: true, sandbox: true, name: "toLocaleString", length: 0,
        call: (args, context) => {
          const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
          return formatNumberLocale(primitiveReceiver(context?.thisValue, "bigint") as bigint, args, budget, context);
        } }),
      writable: true, configurable: true
    },
    [Symbol.toStringTag]: { value: "BigInt", configurable: true }
  });
  const properties = materializeFunctionProperties(constructor);
  Object.defineProperty(properties, "prototype", { value: prototype, writable: false });
  for (const name of ["asIntN", "asUintN"] as const) {
    Object.defineProperty(properties, name, {
      writable: true, configurable: true,
      value: createSandboxClosure({ sandbox: true, name, length: 2,
        call: async ([bits, input], context) => {
          const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
          const number = await sandboxNumber(bits, budget, context);
          const width = Number.isNaN(number) ? 0 : Math.trunc(number);
          if (width < 0 || !Number.isSafeInteger(width)) throw new RangeError("Invalid BigInt width.");
          const value = await sandboxBigInt(input, budget, context);
          const size = value.toString(16).length;
          budget.visitNode(size);
          if (width >= size * 4 + 1 && (name === "asIntN" || value >= 0n)) return value;
          const allocation = {};
          budget.setRetainedDataUsage(allocation, Math.ceil(width / 4) + 1);
          try { return BigInt[name](width, value); }
          finally { budget.setRetainedDataUsage(allocation, 0); }
        } })
    });
  }
  installBoxedPrototype(realmBudget, prototype, constructor, "bigint");
  return constructor;
}
