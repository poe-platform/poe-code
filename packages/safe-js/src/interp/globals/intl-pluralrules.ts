import {isFatalSandboxError, resumableBudgetErrors, type Budget} from "../budget.js";
import { reflectionMethods } from "../reflection-frame.js";
import type { PropertyOperationState } from "../property-operation-state.js";
import { getFunctionRealmPrototype } from "../function-realm.js";
import { readPropertyDescriptor } from "../accessors.js";
import { createIntlSupportedLocalesOf, canonicalizeGuestLocales, convertIntlOption, intlOptionsObject, readIntlProperty, type LocaleListState, type IntlOptionState } from "../intl-options.js";
import { createSandboxPluralRules, selectPlural, pluralRulesState } from "../intl-pluralrules.js";
import { numberFormatValue, type NumberFormatValueState } from "../intl-numberformat.js";
import { readIntlDigitOptions, type IntlDigitOptionsState } from "../intl-digit-options.js";
import { createIntrinsicObject, getSandboxPropertyDescriptor, materializeFunctionProperties, setSandboxPrototype } from "../object-model.js";
import { retainValues } from "../resources.js";
import { allocateIntrinsicData, allocateProducedSandboxValue, createSandboxClosure, type SandboxClosure, type SandboxValue } from "../values.js";

const supportedLocalesOf = Intl.PluralRules.supportedLocalesOf;
const optionTypes = [
  ["localeMatcher", ["lookup", "best fit"]],
  ["type", ["cardinal", "ordinal"]],
  ["notation", ["standard", "scientific", "engineering", "compact"]],
  ["compactDisplay", ["short", "long"]]
] as const;

export function createPluralRulesConstructor(realmBudget: Budget): SandboxClosure {
  const prototype = createIntrinsicObject();
  const constructor = createSandboxClosure({
    guest: true, sandbox: true, name: "PluralRules", length: 0,
    call: () => { throw new TypeError("Constructor PluralRules requires 'new'."); },
    construct: async ([input, options], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const frame = context?.reflectionFrame;
      const state = (frame === undefined ? {phase: "prototype"} : frame.state ??= {phase: "prototype"}) as {
        phase: string; prototype?: SandboxValue; property?: PropertyOperationState; locales?: LocaleListState;
        options?: {
          phase: string; index: number; input: SandboxValue; options: Record<string, string | number | boolean>;
          current?: SandboxValue; property?: PropertyOperationState; option?: IntlOptionState; digits?: IntlDigitOptionsState;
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
            : getFunctionRealmPrototype(target, "Intl.PluralRules", prototype);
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
          while (progress.index < optionTypes.length) {
            const [key, type] = optionTypes[progress.index];
            if (progress.phase === "step") {budget.visitNode(); progress.phase = "get";}
            if (progress.phase === "get") {
              progress.current = await readIntlProperty(progress.input, key, budget, context, progress.property ??= {phase: "init"});
              delete progress.property; progress.phase = "convert";
            }
            if (progress.current !== undefined) progress.options[key] = await convertIntlOption(progress.current, key, type, budget, context,
              undefined, progress.option ??= {cursor: 0});
            delete progress.current; delete progress.option; progress.index++; progress.phase = "step";
          }
          progress.phase = "digits";
          Object.assign(progress.options, await readIntlDigitOptions(progress.input,
            {minimum: 0, maximum: 3, notation: progress.options.notation as string ?? "standard"}, budget, context,
            progress.digits ??= {phase: "step", index: 0, options: Object.create(null), digits: Object.create(null)}));
          state.result = createSandboxPluralRules(state.locales!.locales, progress.options);
          delete state.locales; delete state.options; state.phase = "install";
        }
        setSandboxPrototype(state.result as object, state.prototype as object, budget, true, state.lookup ??= {});
        return allocateProducedSandboxValue(state.result!, budget);
      } finally { release(); }
    }
  });
  reflectionMethods.set(constructor, "Intl.PluralRules.create");
  const properties = materializeFunctionProperties(constructor);
  Object.defineProperty(properties, "prototype", { value: prototype, writable: false, configurable: false });
  Object.defineProperty(properties, "supportedLocalesOf", {value: createIntlSupportedLocalesOf(realmBudget, "Intl.PluralRules.supportedLocalesOf", supportedLocalesOf), writable: true, configurable: true});
  Object.defineProperties(prototype, {
    constructor: { value: constructor, writable: true, configurable: true },
    [Symbol.toStringTag]: { value: "Intl.PluralRules", configurable: true },
    resolvedOptions: { value: createSandboxClosure({
      guest: true, sandbox: true, name: "resolvedOptions", length: 0,
      call: (_args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const options = pluralRulesState(context?.thisValue).options;
        return allocateIntrinsicData({ ...options, pluralCategories: [...options.pluralCategories as string[]] }, budget);
      }
    }), writable: true, configurable: true }
  });
  for (const method of ["select", "selectRange"] as const) {
    const range = method === "selectRange";
    const closure = createSandboxClosure({
      guest: true, sandbox: true, name: method, length: range ? 2 : 1,
      call: async ([first, second], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const receiver = context?.thisValue;
        pluralRulesState(receiver);
        if (range && (first === undefined || second === undefined)) throw new TypeError("PluralRules range requires both values.");
        const frame = context?.reflectionFrame;
        const state = (frame === undefined ? {index: 0, values: []} : frame.state ??= {index: 0, values: []}) as {
          index: number; values: Array<string | number | bigint>; current?: NumberFormatValueState; result?: string;
        };
        const release = retainValues(budget, () => [receiver, first, second, state]);
        try {
          while (state.index < (range ? 2 : 1)) {
            state.values.push(await numberFormatValue(state.index === 0 ? first : second, budget, context,
              state.current ??= {phase: "primitive", index: 0}));
            delete state.current;
            state.index++;
          }
          state.result ??= selectPlural(receiver, state.values);
          try {return budget.allocateString(state.result);}
          catch (error) {
            if (frame !== undefined && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
            throw error;
          }
        } finally { release(); }
      }
    });
    reflectionMethods.set(closure, `Intl.PluralRules.${method}`);
    Object.defineProperty(prototype, method, {value: closure, writable: true, configurable: true});
  }
  return constructor;
}
