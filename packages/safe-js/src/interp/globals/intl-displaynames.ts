import type {PropertyOperationState} from "../property-operation-state.js";
import {reflectionMethods} from "../reflection-frame.js";
import {isFatalSandboxError, resumableBudgetErrors, type Budget} from "../budget.js";
import { getFunctionRealmPrototype } from "../function-realm.js";
import { readPropertyDescriptor } from "../accessors.js";
import { createIntlSupportedLocalesOf, canonicalizeGuestLocales, type LocaleListState } from "../intl-options.js";
import { createSandboxDisplayNames, displayName, displayNamesState, readDisplayNamesOptions, type DisplayNamesOptionsState } from "../intl-displaynames.js";
import { objectToPrimitive } from "../string-coercion.js";
import { createIntrinsicObject, getSandboxPropertyDescriptor, materializeFunctionProperties, setSandboxPrototype } from "../object-model.js";
import { retainValues } from "../resources.js";
import { allocateIntrinsicData, allocateProducedSandboxValue, createSandboxClosure, type SandboxClosure, type SandboxValue } from "../values.js";

const supportedLocalesOf = Intl.DisplayNames.supportedLocalesOf;

export function createDisplayNamesConstructor(realmBudget: Budget): SandboxClosure {
  const prototype = createIntrinsicObject();
  const constructor = createSandboxClosure({
    guest: true, sandbox: true, name: "DisplayNames", length: 2,
    call: () => { throw new TypeError("Constructor DisplayNames requires 'new'."); },
    construct: async ([input, options], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const frame = context?.reflectionFrame;
      const state = (frame === undefined ? {phase: "prototype"} : frame.state ??= {phase: "prototype"}) as {
        phase: string; prototype?: SandboxValue; property?: PropertyOperationState;
        locales?: LocaleListState; options?: DisplayNamesOptionsState; result?: SandboxValue;
        lookup?: {value?: SandboxValue; depth?: number};
      };
      const release = retainValues(budget, () => [state]);
      try {
        if (state.phase === "prototype") {
          const target = context?.newTarget;
          const selected = target === undefined || target === constructor ? prototype
            : context?.getProperty !== undefined ? await context.getProperty(target, "prototype", context.sourceReference, state.property ??= {phase: "init"})
            : await readPropertyDescriptor(getSandboxPropertyDescriptor(target, "prototype", budget) ?? {value: undefined}, target, context);
          state.prototype = selected !== null && typeof selected === "object" ? selected
            : getFunctionRealmPrototype(target, "Intl.DisplayNames", prototype);
          delete state.property;
          state.phase = "locales";
        }
        if (state.phase === "locales") {
          await canonicalizeGuestLocales(input, budget, context,
            state.locales ??= {phase: "init", locales: [], length: 0, index: 0, cursor: 0});
          state.phase = "options";
        }
        if (state.phase === "options") {
          const converted = await readDisplayNamesOptions(options, budget, context,
            state.options ??= {phase: "init", index: 0, options: Object.create(null)});
          state.result = createSandboxDisplayNames(state.locales!.locales, converted as unknown as Intl.DisplayNamesOptions);
          delete state.locales;
          delete state.options;
          state.phase = "install";
        }
        setSandboxPrototype(state.result as object, state.prototype as object, budget, true, state.lookup ??= {});
        return allocateProducedSandboxValue(state.result!, budget);
      } finally { release(); }
    }
  });
  reflectionMethods.set(constructor, "Intl.DisplayNames.create");
  const properties = materializeFunctionProperties(constructor);
  Object.defineProperty(properties, "prototype", { value: prototype, writable: false, configurable: false });
  Object.defineProperty(properties, "supportedLocalesOf", {value: createIntlSupportedLocalesOf(realmBudget, "Intl.DisplayNames.supportedLocalesOf", supportedLocalesOf), writable: true, configurable: true});
  Object.defineProperties(prototype, {
    constructor: { value: constructor, writable: true, configurable: true },
    [Symbol.toStringTag]: { value: "Intl.DisplayNames", configurable: true },
    resolvedOptions: { value: createSandboxClosure({
      guest: true, sandbox: true, name: "resolvedOptions", length: 0,
      call: (_args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        return allocateIntrinsicData({ ...displayNamesState(context?.thisValue).options }, budget);
      }
    }), writable: true, configurable: true }
  });
  const of = createSandboxClosure({
      guest: true, sandbox: true, name: "of", length: 1,
      call: async ([input], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const receiver = context?.thisValue;
        displayNamesState(receiver);
        const frame = context?.reflectionFrame;
        const state = (frame?.state ?? {index: 0}) as {index: number; code?: string; admit?: true; result?: string};
        if (frame !== undefined) frame.state = state;
        const release = retainValues(budget, () => [receiver, input, state]);
        try {
          if (state.code === undefined) {
            const primitive = input !== null && typeof input === "object"
              ? await objectToPrimitive(input, budget, context, new Set(), "string", false,
                frame === undefined ? undefined : frame.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : input;
            if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
            if (typeof primitive === "function") throw new TypeError("Expected a sandbox value.");
            state.code = String(primitive);
            if (frame !== undefined) delete frame.conversion;
            state.admit = true;
          }
          if (state.admit) {
            try {budget.allocateString(state.code);}
            catch (error) {
              if (frame !== undefined && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
              throw error;
            }
            delete state.admit;
          }
          while (state.index < state.code.length) {budget.visitNode(); state.index++;}
          if (state.result === undefined) {
            const result = displayName(receiver, state.code);
            if (result === undefined) return undefined;
            state.result = result;
          }
          try {return budget.allocateString(state.result);}
          catch (error) {
            if (frame !== undefined && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
            throw error;
          }
        } finally { release(); }
      }
    });
  reflectionMethods.set(of, "Intl.DisplayNames.of");
  Object.defineProperty(prototype, "of", {value: of, writable: true, configurable: true});
  return constructor;
}
