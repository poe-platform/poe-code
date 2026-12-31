import {isFatalSandboxError, resumableBudgetErrors, type Budget} from "../budget.js";
import { getFunctionRealmPrototype } from "../function-realm.js";
import { readPropertyDescriptor } from "../accessors.js";
import { createIntlResolvedOptions, createIntlSupportedLocalesOf, canonicalizeGuestLocales, convertIntlOption, intlOptionsObject, readIntlProperty, type LocaleListState, type IntlOptionState } from "../intl-options.js";
import { containingSegment, createSandboxSegmenter, createSandboxSegments, segmenterState, segmentState, segmenterOptions } from "../intl-segmenter.js";
import { registerBuiltinIdentities, resolveIntrinsicIdentity } from "../intrinsics.js";
import { createIntrinsicObject, getSandboxPropertyDescriptor, materializeFunctionProperties, registerIntrinsicFunction, registerIntrinsicObject, setSandboxPrototype, storePrototype } from "../object-model.js";
import { reflectionMethods } from "../reflection-frame.js";
import type { PropertyOperationState } from "../property-operation-state.js";
import { retainValues } from "../resources.js";
import { objectToPrimitive, sandboxNumber } from "../string-coercion.js";
import { allocateIntrinsicData, allocateProducedSandboxValue, createSandboxClosure, type SandboxClosure, type SandboxValue } from "../values.js";

const supportedLocalesOf = Intl.Segmenter.supportedLocalesOf;

export function createSegmenterConstructor(realmBudget: Budget): SandboxClosure {
  const prototype = createIntrinsicObject();
  const segmentsPrototype = createIntrinsicObject();
  const iteratorPrototype = createIntrinsicObject();
  setSandboxPrototype(iteratorPrototype, resolveIntrinsicIdentity(realmBudget, '["%IteratorPrototype%"]'));
  const constructor = createSandboxClosure({
    guest: true, sandbox: true, name: "Segmenter", length: 0,
    call: () => { throw new TypeError("Constructor Segmenter requires 'new'."); },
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
            : getFunctionRealmPrototype(target, "Intl.Segmenter", prototype);
          delete state.property; state.phase = "locales";
        }
        if (state.phase === "locales") {
          await canonicalizeGuestLocales(input, budget, context,
            state.locales ??= {phase: "init", locales: [], length: 0, index: 0, cursor: 0});
          state.phase = "options";
        }
        if (state.phase === "options") {
          if (options !== undefined && (options === null || typeof options !== "object"))
            throw new TypeError("Intl.Segmenter options must be an object.");
          state.options ??= {phase: "step", index: 0, input: intlOptionsObject(options, budget), options: Object.create(null)};
          const progress = state.options;
          while (progress.index < segmenterOptions.length) {
            const [key, type] = segmenterOptions[progress.index];
            if (progress.phase === "step") {budget.visitNode(); progress.phase = "get";}
            if (progress.phase === "get") {
              progress.current = await readIntlProperty(progress.input, key, budget, context, progress.property ??= {phase: "init"});
              delete progress.property; progress.phase = "convert";
            }
            if (progress.current !== undefined) progress.options[key] = await convertIntlOption(progress.current, key, type, budget, context,
              undefined, progress.option ??= {cursor: 0}) as string;
            delete progress.current; delete progress.option; progress.index++; progress.phase = "step";
          }
          state.result = createSandboxSegmenter(state.locales!.locales, progress.options);
          delete state.locales; delete state.options; state.phase = "install";
        }
        setSandboxPrototype(state.result as object, state.prototype as object, budget, true, state.lookup ??= {});
        return allocateProducedSandboxValue(state.result!, budget);
      } finally { release(); }
    }
  });
  reflectionMethods.set(constructor, "Intl.Segmenter.create");
  const properties = materializeFunctionProperties(constructor);
  Object.defineProperty(properties, "prototype", { value: prototype, writable: false, configurable: false });
  Object.defineProperty(properties, "supportedLocalesOf", {value: createIntlSupportedLocalesOf(realmBudget, "Intl.Segmenter.supportedLocalesOf", supportedLocalesOf), writable: true, configurable: true});
  Object.defineProperties(prototype, {
    constructor: { value: constructor, writable: true, configurable: true },
    [Symbol.toStringTag]: { value: "Intl.Segmenter", configurable: true },
    resolvedOptions: { value: createIntlResolvedOptions(realmBudget, "Intl.Segmenter.resolvedOptions",
      receiver => ({...segmenterState(receiver).options})), writable: true, configurable: true },
    segment: { value: createSandboxClosure({
      guest: true, sandbox: true, name: "segment", length: 1,
      call: async ([input], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const receiver = context?.thisValue;
        segmenterState(receiver);
        const frame = context?.reflectionFrame;
        const progress = (frame?.state ?? {phase: "input", index: 0}) as {phase: "input" | "admit" | "cost"; index: number; text?: string};
        if (frame !== undefined) frame.state = progress;
        const release = retainValues(budget, () => [receiver, input, progress]);
        try {
          if (progress.phase === "input") {
            const primitive = input !== null && typeof input === "object"
              ? await objectToPrimitive(input, budget, context, new Set(), "string", false,
                frame === undefined ? undefined : frame.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : input;
            if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
            if (typeof primitive === "function") throw new TypeError("Expected a sandbox value.");
            progress.text = String(primitive);
            if (frame !== undefined) delete frame.conversion;
            progress.phase = "admit";
          }
          if (progress.phase === "admit") {
            try {budget.allocateString(progress.text!);}
            catch (error) {
              if (frame !== undefined && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
              throw error;
            }
            progress.phase = "cost";
          }
          while (progress.index < progress.text!.length) {
            const cost = Math.min(progress.text!.length - progress.index, Math.max(1, (budget.limits.maxSteps ?? Infinity) - budget.stepsUsed));
            budget.visitNode(cost); progress.index += cost;
          }
          const value = createSandboxSegments({ segmenter: receiver as ReturnType<typeof createIntrinsicObject>, input: progress.text! });
          storePrototype(value, segmentsPrototype);
          return allocateProducedSandboxValue(value, budget);
        } finally { release(); }
      }
    }), writable: true, configurable: true }
  });
  reflectionMethods.set(Object.getOwnPropertyDescriptor(prototype, "segment")!.value, "Intl.Segmenter.segment");
  const containing = createSandboxClosure({
    guest: true, sandbox: true, name: "containing", length: 1,
    call: async ([input], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const receiver = context?.thisValue;
      segmentState(receiver, false);
      const frame = context?.reflectionFrame;
      const progress = (frame?.state ?? {phase: "input", index: 0, source: receiver}) as {
        phase: "input" | "cost"; index: number; source: SandboxValue; offset?: number; result?: SandboxValue;
      };
      if (frame !== undefined) frame.state = progress;
      const release = retainValues(budget, () => [receiver, input, progress]);
      try {
        if (progress.phase === "input") {
          const number = await sandboxNumber(input, budget, context, false,
            frame === undefined ? undefined : frame.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
          if (frame !== undefined) delete frame.conversion;
          progress.offset = Number.isNaN(number) ? 0 : Math.trunc(number);
          progress.phase = "cost";
        }
        if (!Object.hasOwn(progress, "result"))
          progress.result = containingSegment(receiver, progress.offset!, false, budget, progress);
        return allocateIntrinsicData(progress.result, budget);
      } catch (error) {
        if (frame !== undefined && Object.hasOwn(progress, "result") && isFatalSandboxError(error) && error.budget === "stringLength")
          resumableBudgetErrors.add(error);
        throw error;
      } finally { release(); }
    }
  });
  const iterate = createSandboxClosure({
    guest: true, sandbox: true, name: "[Symbol.iterator]", length: 0,
    call: (_args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const state = segmentState(context?.thisValue, false);
      const frame = context?.reflectionFrame;
      const progress = (frame?.state ?? {index: 0, source: context?.thisValue}) as {index: number; source: SandboxValue};
      if (frame !== undefined) frame.state = progress;
      while (progress.index < state.input.length) {
        const cost = Math.min(state.input.length - progress.index, Math.max(1, (budget.limits.maxSteps ?? Infinity) - budget.stepsUsed));
        budget.visitNode(cost); progress.index += cost;
      }
      const value = createSandboxSegments({ segmenter: state.segmenter, input: state.input, index: 0 });
      storePrototype(value, iteratorPrototype);
      return allocateProducedSandboxValue(value, budget);
    }
  });
  const next = createSandboxClosure({
    guest: true, sandbox: true, name: "next", length: 0,
    call: (_args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const receiver = context?.thisValue;
      const state = segmentState(receiver, true);
      const frame = context?.reflectionFrame;
      const progress = (frame?.state ?? {index: 0, source: receiver}) as {index: number; source: SandboxValue; result?: SandboxValue};
      if (frame !== undefined) frame.state = progress;
      const release = retainValues(budget, () => [progress]);
      try {
        if (!Object.hasOwn(progress, "result")) {
          const value = containingSegment(receiver, state.index!, true, budget, progress);
          progress.result = {value, done: value === undefined};
        }
        return allocateIntrinsicData(progress.result, budget);
      } catch (error) {
        if (frame !== undefined && Object.hasOwn(progress, "result") && isFatalSandboxError(error) && error.budget === "stringLength")
          resumableBudgetErrors.add(error);
        throw error;
      } finally { release(); }
    }
  });
  reflectionMethods.set(containing, "Segments.containing");
  reflectionMethods.set(iterate, "Segments.iterator");
  reflectionMethods.set(next, "SegmentIterator.next");
  Object.defineProperties(segmentsPrototype, {
    containing: { value: containing, writable: true, configurable: true },
    [Symbol.iterator]: { value: iterate, writable: true, configurable: true }
  });
  Object.defineProperties(iteratorPrototype, {
    next: { value: next, writable: true, configurable: true },
    [Symbol.toStringTag]: { value: "Segmenter String Iterator", configurable: true }
  });
  registerBuiltinIdentities(realmBudget, { "%IntlSegmentsPrototype%": segmentsPrototype, "%IntlSegmentIteratorPrototype%": iteratorPrototype });
  for (const closure of [containing, iterate, next]) registerIntrinsicFunction(realmBudget, closure);
  for (const value of [segmentsPrototype, iteratorPrototype]) registerIntrinsicObject(realmBudget, value);
  return constructor;
}
