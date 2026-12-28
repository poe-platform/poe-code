import type { Budget } from "../budget.js";
import { primitiveReceiver } from "../boxed.js";
import { createIntrinsicObject, installBoxedPrototype, materializeFunctionProperties } from "../object-model.js";
import { objectToPrimitive, sandboxNumber, type PrimitiveConversionState } from "../string-coercion.js";
import { createSandboxClosure, type SandboxCallContext, type SandboxValue } from "../values.js";
import { formatNumberLocale } from "../number-locale.js";
import { reflectionMethods } from "../reflection-frame.js";

export async function sandboxBigInt(value: SandboxValue, budget: Budget, context?: SandboxCallContext, allowNumber = false, progress?: PrimitiveConversionState): Promise<bigint> {
    const primitive = value !== null && typeof value === "object"
      ? await objectToPrimitive(value, budget, context, new Set(), "number", false, progress) : value;
    return budgetedBigInt(primitive, budget, allowNumber);
}

export function budgetedBigInt(primitive: SandboxValue, budget: Budget, allowNumber = false, progress?: {index: number}): bigint {
    if (typeof primitive === "bigint") return primitive;
    if (typeof primitive !== "string" && typeof primitive !== "boolean" && !(allowNumber && typeof primitive === "number"))
      throw new TypeError("Cannot convert value to BigInt.");
    const size = typeof primitive === "string" ? primitive.length : 256;
    if (progress === undefined) budget.visitNode(size);
    else while (progress.index < size) {
      const cost = Math.min(size - progress.index, Math.max(1, (budget.limits.maxSteps ?? Infinity) - budget.stepsUsed));
      budget.visitNode(cost);
      progress.index += cost;
    }
    const allocation = {};
    budget.setRetainedDataUsage(allocation, size);
    try { return BigInt(primitive); }
    finally { budget.setRetainedDataUsage(allocation, 0); }
}

export function createBigIntGlobal(realmBudget: Budget) {
  const constructor = createSandboxClosure({
    guest: true, sandbox: true, name: "BigInt", length: 1,
    construct: () => { throw new TypeError("BigInt cannot be constructed."); },
    call: async ([value], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const frame = context?.reflectionFrame;
      if (frame === undefined) return sandboxBigInt(value, budget, context, true);
      frame.state ??= {phase: "value"};
      if ((frame.state as {phase: string}).phase === "value") {
        const primitive = value !== null && typeof value === "object"
          ? await objectToPrimitive(value, budget, context, new Set(), "number", false,
            frame.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : value;
        frame.state = {phase: "cost", value: primitive, index: 0};
        delete frame.conversion;
      }
      const progress = frame.state as {value: SandboxValue; index: number};
      return budgetedBigInt(progress.value, budget, true, progress);
    }
  });
  reflectionMethods.set(constructor, "BigInt.create");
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
          const frame = context?.reflectionFrame;
          const state = (frame?.state ?? {phase: "radix", index: 0}) as {phase: "radix" | "format"; index: number; radix?: number};
          if (frame !== undefined) frame.state = state;
          if (state.phase === "radix") {
            state.radix = radix === undefined ? 10 : await sandboxNumber(radix, budget, context, false,
              frame === undefined ? undefined : frame.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
            if (frame !== undefined) delete frame.conversion;
            state.phase = "format";
          }
          const allocation = {};
          const size = value.toString(16).length * 4;
          while (state.index < size) {budget.visitNode(); state.index++;}
          budget.setRetainedDataUsage(allocation, size);
          try { return budget.allocateString(value.toString(state.radix)); }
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
  reflectionMethods.set(Object.getOwnPropertyDescriptor(prototype, "toLocaleString")!.value, "BigInt.toLocaleString");
  reflectionMethods.set(Object.getOwnPropertyDescriptor(prototype, "toString")!.value, "BigInt.toString");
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
