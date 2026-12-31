import {reflectionMethods} from "../reflection-frame.js";
import type {PropertyOperationState} from "../property-operation-state.js";
import {isFatalSandboxError, resumableBudgetErrors, type Budget} from "../budget.js";
import { getFunctionRealmPrototype } from "../function-realm.js";
import { accessorAdapter, readPropertyDescriptor } from "../accessors.js";
import { createBoundFunction } from "../bound-function.js";
import { invokeBuiltinClosure } from "../builtin-call.js";
import { collatorState, compareCollatorStrings, createSandboxCollator, readCollatorOptions, type CollatorOptionsState } from "../intl-collator.js";
import { createIntlSupportedLocalesOf, canonicalizeGuestLocales, type LocaleListState } from "../intl-options.js";
import { registerBuiltinIdentities } from "../intrinsics.js";
import { createIntrinsicObject, getSandboxPropertyDescriptor, materializeFunctionProperties, registerIntrinsicFunction, setSandboxPrototype } from "../object-model.js";
import { retainValues } from "../resources.js";
import { objectToPrimitive } from "../string-coercion.js";
import { allocateIntrinsicData, allocateProducedSandboxValue, createSandboxClosure, type SandboxCallContext, type SandboxClosure, type SandboxValue } from "../values.js";

const supportedLocalesOf = Intl.Collator.supportedLocalesOf;

export function createCollatorConstructor(realmBudget: Budget): SandboxClosure {
  const prototype = createIntrinsicObject();
  const compareTarget = createSandboxClosure({
    guest: true, sandbox: true, name: "", length: 2,
    call: async (args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const frame = context?.reflectionFrame;
      const state = (frame?.state ?? {index: 0, cursor: 0, values: []}) as {index: number; cursor: number; values: string[]};
      if (frame !== undefined) frame.state = state;
      const release = retainValues(budget, () => [context?.thisValue, state]);
      try {
        while (state.index < 2) {
          if (state.values.length === state.index) {
            const value = args[state.index];
            const primitive = value !== null && typeof value === "object"
              ? await objectToPrimitive(value, budget, context, new Set(), "string", false,
                frame === undefined ? undefined : frame.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : value;
            if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
            if (typeof primitive === "function") throw new TypeError("Expected a sandbox value.");
            state.values.push(String(primitive));
            if (frame !== undefined) delete frame.conversion;
          }
          try {budget.allocateString(state.values[state.index]);}
          catch (error) {
            if (frame !== undefined && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
            throw error;
          }
          state.index++;
        }
        while (state.cursor < state.values[0].length + state.values[1].length) {budget.visitNode(); state.cursor++;}
        return compareCollatorStrings(context?.thisValue, state.values[0], state.values[1]);
      } finally { release(); }
    }
  });
  reflectionMethods.set(compareTarget, "Intl.Collator.compare");
  registerBuiltinIdentities(realmBudget, { "%CollatorCompare%": compareTarget });
  registerIntrinsicFunction(realmBudget, compareTarget);
  const initialize = async ([input, options]: readonly SandboxValue[], context?: SandboxCallContext): Promise<SandboxValue> => {
    const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
    const frame = context?.reflectionFrame;
    const state = (frame === undefined ? {phase: "prototype"} : frame.state ??= {phase: "prototype"}) as {
      phase: string; prototype?: SandboxValue; property?: PropertyOperationState;
      locales?: LocaleListState; options?: CollatorOptionsState; result?: SandboxValue;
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
          : getFunctionRealmPrototype(target, "Intl.Collator", prototype);
        delete state.property;
        state.phase = "locales";
      }
      if (state.phase === "locales") {
        await canonicalizeGuestLocales(input, budget, context,
          state.locales ??= {phase: "init", locales: [], length: 0, index: 0, cursor: 0});
        state.phase = "options";
      }
      if (state.phase === "options") {
        const converted = await readCollatorOptions(options, budget, context, undefined,
          state.options ??= {phase: "init", index: 0, options: Object.create(null)});
        state.result = createSandboxCollator(state.locales!.locales, converted);
        delete state.locales;
        delete state.options;
        state.phase = "install";
      }
      setSandboxPrototype(state.result as object, state.prototype as object, budget, true, state.lookup ??= {});
      return allocateProducedSandboxValue(state.result!, budget);
    } finally { release(); }
  };
  const constructor = createSandboxClosure({
    guest: true, sandbox: true, name: "Collator", length: 0,
    construct: initialize,
    call: (args, context) => initialize(args, { ...context, stack: context?.stack ?? [], thisValue: context?.thisValue, newTarget: undefined })
  });
  reflectionMethods.set(constructor, "Intl.Collator.create");
  const properties = materializeFunctionProperties(constructor);
  Object.defineProperty(properties, "prototype", { value: prototype, writable: false, configurable: false });
  Object.defineProperty(properties, "supportedLocalesOf", {value: createIntlSupportedLocalesOf(realmBudget, "Intl.Collator.supportedLocalesOf", supportedLocalesOf), writable: true, configurable: true});
  Object.defineProperties(prototype, {
    constructor: { value: constructor, writable: true, configurable: true },
    [Symbol.toStringTag]: { value: "Intl.Collator", configurable: true },
    resolvedOptions: { value: createSandboxClosure({
      guest: true, sandbox: true, name: "resolvedOptions", length: 0,
      call: (_args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        return allocateIntrinsicData({ ...collatorState(context?.thisValue).options }, budget);
      }
    }), writable: true, configurable: true },
    compare: { get: accessorAdapter(createSandboxClosure({
      guest: true, sandbox: true, name: "get compare", length: 0,
      call: (_args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const receiver = context?.thisValue;
        const state = collatorState(receiver);
        if (state.compare === undefined) {
          state.compare = createBoundFunction({ target: compareTarget, thisValue: receiver, args: [] }, "", 2,
            (target, args, stack, thisValue, _construct, _newTarget, callContext) => invokeBuiltinClosure(target, args, budget, { ...callContext, stack, thisValue }, thisValue));
          allocateProducedSandboxValue(state.compare, budget);
        }
        return state.compare;
      }
    }), "get"), configurable: true }
  });
  return constructor;
}
