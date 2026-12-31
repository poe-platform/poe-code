import { isFatalSandboxError, resumableBudgetErrors, type Budget } from "../budget.js";
import { isFatalHostError } from "../host-call.js";
import { isCapturedException } from "../exceptions.js";
import { invokeBuiltinClosure } from "../builtin-call.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import { reflectionMethods } from "../reflection-frame.js";
import type { PropertyOperationState } from "../property-operation-state.js";
import { getFunctionRealmPrototype } from "../function-realm.js";
import { readPropertyDescriptor } from "../accessors.js";
import { createDataCheckpoint } from "../data-checkpoint.js";
import { createIntlSupportedLocalesOf, canonicalizeGuestLocales, convertIntlOption, intlOptionsObject, readIntlProperty, type LocaleListState, type IntlOptionState } from "../intl-options.js";
import { createSandboxListFormat, formatList, listFormatState, listFormatOptions } from "../intl-listformat.js";
import { acquireSandboxIterator, closeIterator, readIteratorResult, restoreSandboxIterator, type IteratorAcquisition, type IteratorSnapshot, type SandboxIterator } from "../iteration.js";
import { createIntrinsicObject, getSandboxPropertyDescriptor, materializeFunctionProperties, setSandboxPrototype } from "../object-model.js";
import { retainValues } from "../resources.js";
import { allocateIntrinsicData, allocateProducedSandboxValue, createSandboxClosure, isSandboxClosure, type SandboxCallContext, type SandboxClosure, type SandboxValue } from "../values.js";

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
    const closure = createSandboxClosure({
      guest: true, sandbox: true, name: method, length: 1,
      call: async ([input], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const receiver = context?.thisValue;
        listFormatState(receiver);
        const frame = context?.reflectionFrame;
        const initial = {phase: input === undefined ? "finish" : "acquire", strings: [], index: 0};
        const state = (frame === undefined ? initial : frame.state ??= initial) as {
          phase: string; strings: string[]; index: number; current?: SandboxValue;
          iterator?: IteratorSnapshot; acquisition?: IteratorAcquisition; property?: PropertyOperationState;
          closeMethod?: SandboxClosure; result?: ReturnType<typeof formatList>;
        };
        const caller: SandboxCallContext = {...context, stack: context?.stack ?? [], thisValue: receiver,
          getProperty: context?.getProperty ?? ((value, key, _source, progress) => sandboxGetProperty(value, key, value, budget, bridge, undefined, progress))};
        const bridge: SandboxCallContext = {...caller,
          getProperty: async (value, key, source, progress) => {
            const result = await caller.getProperty!(value, key, source, progress ?? (state.property ??= {phase: "init"}));
            if (progress === undefined) delete state.property;
            return result;
          },
          invokeClosure: caller.invokeClosure ?? ((callee, args, receiver, construct, newTarget) =>
            invokeBuiltinClosure(callee, args, budget, caller, receiver, construct, newTarget))
        };
        let iterator: SandboxIterator | undefined;
        const release = retainValues(budget, () => [receiver, input, state, iterator?.retainedValue]);
        const checkpoint = createDataCheckpoint(budget, bridge);
        try {
          if (state.iterator !== undefined) iterator = await restoreSandboxIterator(state.iterator, budget, bridge);
          for (;;) {
            switch (state.phase) {
              case "acquire":
                iterator = await acquireSandboxIterator(input, budget, bridge, false, undefined, state.acquisition ??= {});
                if (iterator === undefined) throw new TypeError("ListFormat requires an iterable.");
                state.iterator = iterator.snapshot?.() ?? {kind: "unsupported"};
                delete state.acquisition; state.phase = "step";
                break;
              case "step":
                budget.visitNode(); state.phase = "next";
                break;
              case "next": {
                const result = await iterator!.next();
                if (typeof result !== "object" || result === null) throw new TypeError("Iterator result must be an object.");
                state.current = result as unknown as SandboxValue;
                state.iterator = iterator!.snapshot?.() ?? {kind: "unsupported"};
                state.phase = "done";
                break;
              }
              case "done": {
                const done = (await readIteratorResult(iterator!, state.current as unknown as IteratorResult<SandboxValue>, "done", bridge.invokeClosure, undefined, state.property ??= {phase: "init"})).value;
                delete state.property;
                if (done) {delete state.current; delete state.iterator; state.phase = "finish";}
                else state.phase = "value";
                break;
              }
              case "value":
                state.current = (await readIteratorResult(iterator!, state.current as unknown as IteratorResult<SandboxValue>, "value", bridge.invokeClosure, undefined, state.property ??= {phase: "init"})).value;
                delete state.property;
                if (typeof state.current !== "string") {delete state.current; state.phase = "close-method";}
                else state.phase = "cost";
                break;
              case "cost": {
                const value = state.current as string;
                while (state.index < value.length) {
                  const cost = Math.min(value.length - state.index, Math.max(1, (budget.limits.maxSteps ?? Infinity) - budget.stepsUsed));
                  budget.visitNode(cost); state.index += cost;
                }
                budget.allocateArrayLength(state.strings.length + 1);
                state.strings.push(value);
                delete state.current; state.index = 0; state.phase = "step";
                checkpoint(state.strings, value.length + 1);
                break;
              }
              case "close-method":
              case "close":
                try {
                  if (state.iterator?.kind === "guest") {
                    if (state.phase === "close-method") {
                      const close = await bridge.getProperty!(state.iterator.value, "return");
                      if (close === null || close === undefined) {state.phase = "throw"; break;}
                      if (!isSandboxClosure(close)) throw new TypeError("Iterator return must be callable.");
                      state.closeMethod = close; state.phase = "close";
                    }
                    await invokeBuiltinClosure(state.closeMethod!, [], budget, bridge, state.iterator.value);
                  } else await closeIterator(iterator!, true);
                } catch (caught) {
                  const error = isCapturedException(caught) ? caught.reason : caught;
                  if (isFatalSandboxError(error) || isFatalHostError(error)) throw error;
                }
                delete state.closeMethod; delete state.property; state.phase = "throw";
                break;
              case "throw": throw new TypeError("ListFormat requires string elements.");
              case "finish":
                state.result ??= formatList(receiver, state.strings, method === "formatToParts");
                try {return allocateIntrinsicData(state.result, budget);}
                catch (error) {
                  if (frame !== undefined && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
                  throw error;
                }
              default: throw new TypeError("Invalid ListFormat iteration phase.");
            }
          }
        } finally { release(); }
      }
    });
    reflectionMethods.set(closure, `Intl.ListFormat.${method}`);
    Object.defineProperty(prototype, method, { value: closure, writable: true, configurable: true });
  }
  return constructor;
}
