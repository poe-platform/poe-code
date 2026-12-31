import { reflectionMethods, type ReflectionOperation } from "../reflection-frame.js";
import { retainValues } from "../resources.js";
import type { PropertyOperationState } from "../property-operation-state.js";
import { isFatalSandboxError, resumableBudgetErrors, type Budget } from "../budget.js";
import { getFunctionRealmPrototype } from "../function-realm.js";
import { accessorAdapter, readPropertyDescriptor } from "../accessors.js";
import { buildLocaleTag, createSandboxLocale, localeMember, localeTag, type LocaleTagState } from "../intl-locale.js";
import { createIntrinsicObject, getSandboxPropertyDescriptor, materializeFunctionProperties, setSandboxPrototype } from "../object-model.js";
import { allocateIntrinsicData, allocateProducedSandboxValue, createSandboxClosure, type SandboxClosure, type SandboxValue } from "../values.js";

export function createLocaleConstructor(realmBudget: Budget): SandboxClosure {
  const prototype = createIntrinsicObject();
  const constructor = createSandboxClosure({
    guest: true, sandbox: true, name: "Locale", length: 1,
    call: () => { throw new TypeError("Intl.Locale requires new."); },
    construct: async ([tag, options], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const frame = context?.reflectionFrame;
      const state = (frame === undefined ? {phase: "prototype"} : frame.state ??= {phase: "prototype"}) as {
        phase: string; prototype?: SandboxValue; property?: PropertyOperationState; tag?: LocaleTagState;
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
            : getFunctionRealmPrototype(target, "Intl.Locale", prototype);
          delete state.property;
          state.phase = "tag";
        }
        if (state.phase === "tag") {
          state.result = createSandboxLocale(await buildLocaleTag(tag, options, budget, context,
            state.tag ??= {phase: "init", index: 0, cursor: 0}));
          delete state.tag;
          state.phase = "install";
        }
        setSandboxPrototype(state.result as object, state.prototype as object, budget, true, state.lookup ??= {});
        return allocateProducedSandboxValue(state.result!, budget);
      } finally { release(); }
    }
  });
  reflectionMethods.set(constructor, "Intl.Locale.create");
  Object.defineProperty(materializeFunctionProperties(constructor), "prototype", { value: prototype, writable: false, configurable: false });
  Object.defineProperty(prototype, "constructor", { value: constructor, writable: true, configurable: true });
  Object.defineProperty(prototype, Symbol.toStringTag, { value: "Intl.Locale", configurable: true });
  const methods = ["toString", "maximize", "minimize", "getCalendars", "getCollations", "getHourCycles", "getNumberingSystems", "getTimeZones", "getTextInfo", "getWeekInfo"];
  const getters = ["baseName", "language", "script", "region", "variants", "calendar", "collation", "firstDayOfWeek", "hourCycle", "caseFirst", "numeric", "numberingSystem"];
  for (const name of [...methods, ...getters]) {
    const getter = getters.includes(name);
    const closure = createSandboxClosure({
      guest: true, sandbox: true, name: getter ? `get ${name}` : name, length: 0,
      call: (_args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const receiver = context?.thisValue;
        if (name === "maximize" || name === "minimize") {
          const frame = context?.reflectionFrame;
          const state = (frame?.state ?? {result: createSandboxLocale(localeMember(receiver, name) as string), lookup: {}}) as {
            result: SandboxValue; lookup: {value?: SandboxValue; depth?: number};
          };
          if (frame !== undefined) frame.state = state;
          const release = retainValues(budget, () => [state]);
          try {
            setSandboxPrototype(state.result as object, prototype, budget, true, state.lookup);
            return allocateProducedSandboxValue(state.result, budget);
          } finally { release(); }
        }
        if (name.startsWith("get")) {
          const frame = context?.reflectionFrame;
          const state = (frame?.state ?? {result: localeMember(receiver, name)}) as {result: SandboxValue};
          if (frame !== undefined) frame.state = state;
          const release = retainValues(budget, () => [state]);
          try { return allocateIntrinsicData(state.result, budget); }
          catch (error) {
            if (frame !== undefined && isFatalSandboxError(error) && (error.budget === "stringLength" || error.budget === "arrayLength"))
              resumableBudgetErrors.add(error);
            throw error;
          }
          finally { release(); }
        }
        return allocateIntrinsicData(name === "toString" ? localeTag(receiver) : localeMember(receiver, name), budget);
      }
    });
    if (!getter && name !== "toString") reflectionMethods.set(closure, `Intl.Locale.${name}` as ReflectionOperation);
    Object.defineProperty(prototype, name, getter
      ? { get: accessorAdapter(closure, "get"), configurable: true }
      : { value: closure, writable: true, configurable: true });
  }
  return constructor;
}
