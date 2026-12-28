import {reflectionMethods} from "../reflection-frame.js";
import type { Budget } from "../budget.js";
import { getFunctionRealmPrototype } from "../function-realm.js";
import { readPropertyDescriptor } from "../accessors.js";
import { createIntlSupportedLocalesOf, canonicalizeGuestLocales, convertIntlOption, intlOptionsObject, readIntlProperty } from "../intl-options.js";
import { createSandboxRelativeTimeFormat, formatRelativeTime, relativeTimeFormatState } from "../intl-relativetimeformat.js";
import { sandboxNumber, sandboxString } from "../string-coercion.js";
import { createIntrinsicObject, getSandboxPropertyDescriptor, materializeFunctionProperties, setSandboxPrototype } from "../object-model.js";
import { retainValues } from "../resources.js";
import { allocateIntrinsicData, allocateProducedSandboxValue, createSandboxClosure, type SandboxClosure } from "../values.js";

const supportedLocalesOf = Intl.RelativeTimeFormat.supportedLocalesOf;
const optionTypes = [
  ["localeMatcher", ["lookup", "best fit"]],
  ["numberingSystem", "unicodeType"],
  ["style", ["long", "short", "narrow"]],
  ["numeric", ["always", "auto"]]
] as const;

export function createRelativeTimeFormatConstructor(realmBudget: Budget): SandboxClosure {
  const prototype = createIntrinsicObject();
  const constructor = createSandboxClosure({
    guest: true, sandbox: true, name: "RelativeTimeFormat", length: 0,
    call: () => { throw new TypeError("Constructor RelativeTimeFormat requires 'new'."); },
    construct: async ([input, options], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const target = context?.newTarget;
      let selected = target === undefined || target === constructor ? prototype
        : context?.getProperty !== undefined ? await context.getProperty(target, "prototype")
        : await readPropertyDescriptor(getSandboxPropertyDescriptor(target, "prototype", budget) ?? { value: undefined }, target, context);
      if (selected === null || typeof selected !== "object")
        selected = getFunctionRealmPrototype(target, "Intl.RelativeTimeFormat", prototype);
      let locales: string[] = [];
      const converted: Record<string, string> = Object.create(null);
      const release = retainValues(budget, () => [selected, locales, converted]);
      try {
        locales = await canonicalizeGuestLocales(input, budget, context);
        const source = intlOptionsObject(options, budget);
        for (const [key, type] of optionTypes) {
          const raw = await readIntlProperty(source, key, budget, context);
          if (raw !== undefined) converted[key] = await convertIntlOption(raw, key, type, budget, context) as string;
        }
        const value = createSandboxRelativeTimeFormat(locales, converted);
        setSandboxPrototype(value, typeof selected === "object" && selected !== null ? selected : prototype, budget);
        return allocateProducedSandboxValue(value, budget);
      } finally { release(); }
    }
  });
  const properties = materializeFunctionProperties(constructor);
  Object.defineProperty(properties, "prototype", { value: prototype, writable: false, configurable: false });
  Object.defineProperty(properties, "supportedLocalesOf", {value: createIntlSupportedLocalesOf(realmBudget, "Intl.RelativeTimeFormat.supportedLocalesOf", supportedLocalesOf), writable: true, configurable: true});
  Object.defineProperties(prototype, {
    constructor: { value: constructor, writable: true, configurable: true },
    [Symbol.toStringTag]: { value: "Intl.RelativeTimeFormat", configurable: true },
    resolvedOptions: { value: createSandboxClosure({
      guest: true, sandbox: true, name: "resolvedOptions", length: 0,
      call: (_args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        return allocateIntrinsicData({ ...relativeTimeFormatState(context?.thisValue).options }, budget);
      }
    }), writable: true, configurable: true }
  });
  for (const method of ["format", "formatToParts"] as const) {
    const callable = createSandboxClosure({
      guest: true, sandbox: true, name: method, length: 2,
      call: async ([input, unit], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const receiver = context?.thisValue;
        relativeTimeFormatState(receiver);
        const frame = context?.reflectionFrame;
        const state = (frame?.state ?? {phase: "number", index: 0}) as {
          phase: "number" | "unit" | "format"; index: number; value?: number; unit?: string;
        };
        if (frame !== undefined) frame.state = state;
        const release = retainValues(budget, () => [receiver, input, unit, state]);
        try {
          if (state.phase === "number") {
            state.value = await sandboxNumber(input, budget, context, false,
              frame === undefined ? undefined : frame.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
            if (frame !== undefined) delete frame.conversion;
            state.phase = "unit";
          }
          if (state.phase === "unit") {
            state.unit = await sandboxString(unit, budget, context, new Set(),
              frame === undefined ? undefined : frame.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
            if (frame !== undefined) delete frame.conversion;
            state.phase = "format";
          }
          while (state.index < state.unit!.length) {budget.visitNode(); state.index++;}
          return allocateIntrinsicData(formatRelativeTime(receiver, state.value!, state.unit!, method === "formatToParts"), budget);
        } finally { release(); }
      }
    });
    reflectionMethods.set(callable, `Intl.RelativeTimeFormat.${method}`);
    Object.defineProperty(prototype, method, {value: callable, writable: true, configurable: true});
  }
  return constructor;
}
