import {reflectionMethods} from "../reflection-frame.js";
import type { PropertyOperationState } from "../property-operation-state.js";
import {isFatalSandboxError, resumableBudgetErrors, type Budget} from "../budget.js";
import { getFunctionRealmPrototype } from "../function-realm.js";
import { readPropertyDescriptor } from "../accessors.js";
import { createIntlSupportedLocalesOf, canonicalizeGuestLocales, convertIntlOption, intlOptionsObject, readIntlProperty, type LocaleListState, type IntlOptionState } from "../intl-options.js";
import { createSandboxRelativeTimeFormat, formatRelativeTime, relativeTimeFormatState, relativeTimeFormatOptions } from "../intl-relativetimeformat.js";
import { objectToPrimitive, sandboxNumber } from "../string-coercion.js";
import { createIntrinsicObject, getSandboxPropertyDescriptor, materializeFunctionProperties, setSandboxPrototype } from "../object-model.js";
import { retainValues } from "../resources.js";
import { allocateIntrinsicData, allocateProducedSandboxValue, createSandboxClosure, type SandboxClosure, type SandboxValue } from "../values.js";

const supportedLocalesOf = Intl.RelativeTimeFormat.supportedLocalesOf;

export function createRelativeTimeFormatConstructor(realmBudget: Budget): SandboxClosure {
  const prototype = createIntrinsicObject();
  const constructor = createSandboxClosure({
    guest: true, sandbox: true, name: "RelativeTimeFormat", length: 0,
    call: () => { throw new TypeError("Constructor RelativeTimeFormat requires 'new'."); },
    construct: async ([input, options], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const frame = context?.reflectionFrame;
      const state = (frame === undefined ? {phase: "prototype"} : frame.state ??= {phase: "prototype"}) as {
        phase: string; prototype?: SandboxValue; property?: PropertyOperationState; locales?: LocaleListState;
        options?: {
          phase: string; index: number; input: SandboxValue; options: Record<string, string>;
          current?: SandboxValue; property?: PropertyOperationState; option?: IntlOptionState;
        };
        result?: SandboxValue; lookup?: {value?: SandboxValue; depth?: number};
      };
      const release = retainValues(budget, () => [state]);
      try {
        if (state.phase === "prototype") {
          const target = context?.newTarget;
          const selected = target === undefined || target === constructor ? prototype
            : context?.getProperty !== undefined ? await context.getProperty(target, "prototype", context.sourceReference, state.property ??= {phase: "init"})
            : await readPropertyDescriptor(getSandboxPropertyDescriptor(target, "prototype", budget) ?? {value: undefined}, target, context);
          state.prototype = selected !== null && typeof selected === "object" ? selected
            : getFunctionRealmPrototype(target, "Intl.RelativeTimeFormat", prototype);
          delete state.property; state.phase = "locales";
        }
        if (state.phase === "locales") {
          await canonicalizeGuestLocales(input, budget, context,
            state.locales ??= {phase: "init", locales: [], length: 0, index: 0, cursor: 0});
          state.phase = "options";
        }
        if (state.phase === "options") {
          state.options ??= {phase: "step", index: 0, input: intlOptionsObject(options, budget), options: Object.create(null)};
          const progress = state.options;
          while (progress.index < relativeTimeFormatOptions.length) {
            const [key, type] = relativeTimeFormatOptions[progress.index];
            if (progress.phase === "step") {budget.visitNode(); progress.phase = "get";}
            if (progress.phase === "get") {
              progress.current = await readIntlProperty(progress.input, key, budget, context, progress.property ??= {phase: "init"});
              delete progress.property; progress.phase = "convert";
            }
            if (progress.current !== undefined) progress.options[key] = await convertIntlOption(progress.current, key, type, budget, context,
              undefined, progress.option ??= {cursor: 0}) as string;
            delete progress.current; delete progress.option; progress.index++; progress.phase = "step";
          }
          state.result = createSandboxRelativeTimeFormat(state.locales!.locales, progress.options);
          delete state.locales; delete state.options; state.phase = "install";
        }
        setSandboxPrototype(state.result as object, state.prototype as object, budget, true, state.lookup ??= {});
        return allocateProducedSandboxValue(state.result!, budget);
      } finally { release(); }
    }
  });
  reflectionMethods.set(constructor, "Intl.RelativeTimeFormat.create");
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
          phase: "number" | "unit" | "admit" | "format"; index: number; value?: number; unit?: string;
          result?: ReturnType<typeof formatRelativeTime>;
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
            const primitive = unit !== null && typeof unit === "object"
              ? await objectToPrimitive(unit, budget, context, new Set(), "string", false,
                frame === undefined ? undefined : frame.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : unit;
            if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
            if (typeof primitive === "function") throw new TypeError("Expected a sandbox value.");
            state.unit = String(primitive);
            if (frame !== undefined) delete frame.conversion;
            state.phase = "admit";
          }
          if (state.phase === "admit") {
            try {budget.allocateString(state.unit!);}
            catch (error) {
              if (frame !== undefined && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
              throw error;
            }
            state.phase = "format";
          }
          while (state.index < state.unit!.length) {budget.visitNode(); state.index++;}
          state.result ??= formatRelativeTime(receiver, state.value!, state.unit!, method === "formatToParts");
          try {return allocateIntrinsicData(state.result, budget);}
          catch (error) {
            if (frame !== undefined && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
            throw error;
          }
        } finally { release(); }
      }
    });
    reflectionMethods.set(callable, `Intl.RelativeTimeFormat.${method}`);
    Object.defineProperty(prototype, method, {value: callable, writable: true, configurable: true});
  }
  return constructor;
}
