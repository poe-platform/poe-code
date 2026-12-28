import type { Budget } from "../budget.js";
import { reflectionMethods } from "../reflection-frame.js";
import type { PropertyOperationState } from "../property-operation-state.js";
import { getFunctionRealmPrototype } from "../function-realm.js";
import { readPropertyDescriptor } from "../accessors.js";
import { createDataCheckpoint } from "../data-checkpoint.js";
import { createIntlSupportedLocalesOf, canonicalizeGuestLocales, convertIntlOption, intlOptionsObject, readIntlProperty, type LocaleListState, type IntlOptionState } from "../intl-options.js";
import { createSandboxListFormat, formatList, listFormatState, listFormatOptions } from "../intl-listformat.js";
import { acquireSandboxIterator, closeIterator, getSandboxIterator, readIteratorResult, type SandboxIterator } from "../iteration.js";
import { createIntrinsicObject, getSandboxPropertyDescriptor, materializeFunctionProperties, setSandboxPrototype } from "../object-model.js";
import { retainValues } from "../resources.js";
import { allocateIntrinsicData, allocateProducedSandboxValue, createSandboxClosure, type SandboxClosure, type SandboxValue } from "../values.js";

const supportedLocalesOf = Intl.ListFormat.supportedLocalesOf;

export function createListFormatConstructor(realmBudget: Budget): SandboxClosure {
  const prototype = createIntrinsicObject();
  const constructor = createSandboxClosure({
    guest: true, sandbox: true, name: "ListFormat", length: 0,
    call: () => { throw new TypeError("Constructor ListFormat requires 'new'."); },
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
            : getFunctionRealmPrototype(target, "Intl.ListFormat", prototype);
          delete state.property; state.phase = "locales";
        }
        if (state.phase === "locales") {
          await canonicalizeGuestLocales(input, budget, context,
            state.locales ??= {phase: "init", locales: [], length: 0, index: 0, cursor: 0});
          state.phase = "options";
        }
        if (state.phase === "options") {
          if (options !== undefined && (options === null || typeof options !== "object"))
            throw new TypeError("Intl.ListFormat options must be an object.");
          state.options ??= {phase: "step", index: 0, input: intlOptionsObject(options, budget), options: Object.create(null)};
          const progress = state.options;
          while (progress.index < listFormatOptions.length) {
            const [key, type] = listFormatOptions[progress.index];
            if (progress.phase === "step") {budget.visitNode(); progress.phase = "get";}
            if (progress.phase === "get") {
              progress.current = await readIntlProperty(progress.input, key, budget, context, progress.property ??= {phase: "init"});
              delete progress.property; progress.phase = "convert";
            }
            if (progress.current !== undefined) progress.options[key] = await convertIntlOption(progress.current, key, type, budget, context,
              undefined, progress.option ??= {cursor: 0}) as string;
            delete progress.current; delete progress.option; progress.index++; progress.phase = "step";
          }
          state.result = createSandboxListFormat(state.locales!.locales, progress.options);
          delete state.locales; delete state.options; state.phase = "install";
        }
        setSandboxPrototype(state.result as object, state.prototype as object, budget, true, state.lookup ??= {});
        return allocateProducedSandboxValue(state.result!, budget);
      } finally { release(); }
    }
  });
  reflectionMethods.set(constructor, "Intl.ListFormat.create");
  const properties = materializeFunctionProperties(constructor);
  Object.defineProperty(properties, "prototype", { value: prototype, writable: false, configurable: false });
  Object.defineProperty(properties, "supportedLocalesOf", {value: createIntlSupportedLocalesOf(realmBudget, "Intl.ListFormat.supportedLocalesOf", supportedLocalesOf), writable: true, configurable: true});
  Object.defineProperties(prototype, {
    constructor: { value: constructor, writable: true, configurable: true },
    [Symbol.toStringTag]: { value: "Intl.ListFormat", configurable: true },
    resolvedOptions: { value: createSandboxClosure({
      guest: true, sandbox: true, name: "resolvedOptions", length: 0,
      call: (_args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        return allocateIntrinsicData({ ...listFormatState(context?.thisValue).options }, budget);
      }
    }), writable: true, configurable: true }
  });
  for (const method of ["format", "formatToParts"] as const) {
    Object.defineProperty(prototype, method, { value: createSandboxClosure({
      guest: true, sandbox: true, name: method, length: 1,
      call: async ([input], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const receiver = context?.thisValue;
        listFormatState(receiver);
        const strings: string[] = [];
        let iterator: SandboxIterator | undefined;
        const release = retainValues(budget, () => [receiver, strings, iterator?.retainedValue]);
        const checkpoint = createDataCheckpoint(budget, context);
        try {
          if (input !== undefined) {
            iterator = context === undefined ? getSandboxIterator(input, budget)
              : await acquireSandboxIterator(input, budget, context);
            if (iterator === undefined) throw new TypeError("ListFormat requires an iterable.");
            while (true) {
              budget.visitNode();
              const result = await iterator.next();
              if ((await readIteratorResult(iterator, result, "done")).value) break;
              const value = (await readIteratorResult(iterator, result, "value")).value;
              if (typeof value !== "string") {
                await closeIterator(iterator, true);
                throw new TypeError("ListFormat requires string elements.");
              }
              budget.visitNode(value.length);
              budget.allocateArrayLength(strings.length + 1);
              strings.push(value);
              checkpoint(strings, value.length + 1);
            }
          }
          return allocateIntrinsicData(formatList(receiver, strings, method === "formatToParts"), budget);
        } finally { release(); }
      }
    }), writable: true, configurable: true });
  }
  return constructor;
}
