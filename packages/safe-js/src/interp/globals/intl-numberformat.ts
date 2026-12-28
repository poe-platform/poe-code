import type { Budget } from "../budget.js";
import { reflectionMethods } from "../reflection-frame.js";
import type { PropertyOperationState } from "../property-operation-state.js";
import { getFunctionRealmPrototype } from "../function-realm.js";
import { accessorAdapter, readPropertyDescriptor } from "../accessors.js";
import { createBoundFunction } from "../bound-function.js";
import { invokeBuiltinClosure } from "../builtin-call.js";
import { createSandboxNumberFormat, formatNumberValue, numberFormatState, numberFormatValue } from "../intl-numberformat.js";
import { readNumberFormatOptions, type NumberFormatOptionsState } from "../number-locale.js";
import { createIntlSupportedLocalesOf, canonicalizeGuestLocales, type LocaleListState } from "../intl-options.js";
import { registerBuiltinIdentities } from "../intrinsics.js";
import { createIntrinsicObject, getSandboxPropertyDescriptor, materializeFunctionProperties, registerIntrinsicFunction, setSandboxPrototype } from "../object-model.js";
import { retainValues } from "../resources.js";
import { allocateIntrinsicData, allocateProducedSandboxValue, createSandboxClosure, type SandboxCallContext, type SandboxClosure, type SandboxValue } from "../values.js";

const supportedLocalesOf = Intl.NumberFormat.supportedLocalesOf;

export function createNumberFormatConstructor(realmBudget: Budget): SandboxClosure {
  const prototype = createIntrinsicObject();
  const formatTarget = createSandboxClosure({
    guest: true, sandbox: true, name: "", length: 1,
    call: async ([input], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      numberFormatState(context?.thisValue);
      let value: string | number | bigint = 0;
      const release = retainValues(budget, () => [context?.thisValue, value]);
      try {
        value = await numberFormatValue(input, budget, context);
        return allocateIntrinsicData(formatNumberValue(context?.thisValue, "format", [value], budget), budget);
      } finally { release(); }
    }
  });
  registerBuiltinIdentities(realmBudget, { "%NumberFormatFormat%": formatTarget });
  registerIntrinsicFunction(realmBudget, formatTarget);
  const initialize = async ([input, options]: readonly SandboxValue[], context?: SandboxCallContext): Promise<SandboxValue> => {
    const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
    const frame = context?.reflectionFrame;
    const state = (frame === undefined ? {phase: "prototype"} : frame.state ??= {phase: "prototype"}) as {
      phase: string; prototype?: SandboxValue; property?: PropertyOperationState;
      locales?: LocaleListState; options?: NumberFormatOptionsState; result?: SandboxValue;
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
          : getFunctionRealmPrototype(target, "Intl.NumberFormat", prototype);
        delete state.property;
        state.phase = "locales";
      }
      if (state.phase === "locales") {
        await canonicalizeGuestLocales(input, budget, context,
          state.locales ??= {phase: "init", locales: [], length: 0, index: 0, cursor: 0});
        state.phase = "options";
      }
      if (state.phase === "options") {
        const converted = await readNumberFormatOptions(options, state.locales!.locales, budget, context,
          state.options ??= {phase: "init", index: 0, options: Object.create(null)});
        state.result = createSandboxNumberFormat(state.locales!.locales, converted);
        delete state.locales;
        delete state.options;
        state.phase = "install";
      }
      setSandboxPrototype(state.result as object, state.prototype as object, budget, true, state.lookup ??= {});
      return allocateProducedSandboxValue(state.result!, budget);
    } finally { release(); }
  };
  const constructor = createSandboxClosure({
    guest: true, sandbox: true, name: "NumberFormat", length: 0,
    construct: initialize,
    call: (args, context) => initialize(args, { ...context, stack: context?.stack ?? [], thisValue: context?.thisValue, newTarget: undefined })
  });
  reflectionMethods.set(constructor, "Intl.NumberFormat.create");
  const properties = materializeFunctionProperties(constructor);
  Object.defineProperty(properties, "prototype", { value: prototype, writable: false, configurable: false });
  Object.defineProperty(properties, "supportedLocalesOf", {value: createIntlSupportedLocalesOf(realmBudget, "Intl.NumberFormat.supportedLocalesOf", supportedLocalesOf), writable: true, configurable: true});
  Object.defineProperties(prototype, {
    constructor: { value: constructor, writable: true, configurable: true },
    [Symbol.toStringTag]: { value: "Intl.NumberFormat", configurable: true },
    resolvedOptions: { value: createSandboxClosure({
      guest: true, sandbox: true, name: "resolvedOptions", length: 0,
      call: (_args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        return allocateIntrinsicData({ ...numberFormatState(context?.thisValue).options }, budget);
      }
    }), writable: true, configurable: true },
    format: { get: accessorAdapter(createSandboxClosure({
      guest: true, sandbox: true, name: "get format", length: 0,
      call: (_args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const receiver = context?.thisValue;
        const state = numberFormatState(receiver);
        if (state.format === undefined) {
          state.format = createBoundFunction({ target: formatTarget, thisValue: receiver, args: [] }, "", 1,
            (target, args, stack, thisValue, _construct, _newTarget, callContext) => invokeBuiltinClosure(target, args, budget, { ...callContext, stack, thisValue }, thisValue));
          allocateProducedSandboxValue(state.format, budget);
        }
        return state.format;
      }
    }), "get"), configurable: true }
  });
  for (const method of ["formatToParts", "formatRange", "formatRangeToParts"] as const) {
    const range = method !== "formatToParts";
    Object.defineProperty(prototype, method, { value: createSandboxClosure({
      guest: true, sandbox: true, name: method, length: range ? 2 : 1,
      call: async ([first, second], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        numberFormatState(context?.thisValue);
        if (range && (first === undefined || second === undefined)) throw new TypeError("NumberFormat range requires both values.");
        const values: Array<string | number | bigint> = [];
        const release = retainValues(budget, () => [context?.thisValue, values]);
        try {
          values.push(await numberFormatValue(first, budget, context));
          if (range) values.push(await numberFormatValue(second, budget, context));
          return allocateIntrinsicData(formatNumberValue(context?.thisValue, method, values, budget), budget);
        } finally { release(); }
      }
    }), writable: true, configurable: true });
  }
  return constructor;
}
