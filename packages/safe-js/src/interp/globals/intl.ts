import {currencies} from "../../intl-data/dist/numberformat.js";
import { retainValues } from "../resources.js";
import { isFatalSandboxError, resumableBudgetErrors, type Budget } from "../budget.js";
import { createLocaleConstructor } from "./intl-locale.js";
import { createCollatorConstructor } from "./intl-collator.js";
import { createNumberFormatConstructor } from "./intl-numberformat.js";
import { createListFormatConstructor } from "./intl-listformat.js";
import { createRelativeTimeFormatConstructor } from "./intl-relativetimeformat.js";
import { createDisplayNamesConstructor } from "./intl-displaynames.js";
import { createDateTimeFormatConstructor } from "./intl-datetimeformat.js";
import { createPluralRulesConstructor } from "./intl-pluralrules.js";
import { createSegmenterConstructor } from "./intl-segmenter.js";
import { createDurationFormatConstructor } from "./intl-durationformat.js";
import { retainedAccessorClosures } from "../accessors.js";
import {reflectionMethods} from "../reflection-frame.js";
import { canonicalizeGuestLocales, type LocaleListState } from "../intl-options.js";
import { registerBuiltinIdentities } from "../intrinsics.js";
import { createIntrinsicObject, registerIntrinsicFunction, registerIntrinsicObject } from "../object-model.js";
import { objectToPrimitive } from "../string-coercion.js";
import { allocateIntrinsicData, createSandboxClosure, isSandboxClosure, type SandboxCallContext, type SandboxObject, type SandboxValue } from "../values.js";

const supportedValuesOf = Intl.supportedValuesOf;

export function createIntlGlobal(budget: Budget, now: ReturnType<typeof createSandboxClosure>): SandboxObject {
  const methods: Record<string, (args: readonly SandboxValue[], context?: SandboxCallContext) => Promise<SandboxValue>> = {
    getCanonicalLocales: async ([locales], context) => {
      const executionBudget = budget.forExecution(context?.execution?.budget ?? budget);
      const frame = context?.reflectionFrame;
      const state = frame === undefined ? undefined : frame.state ??= {phase: "init", locales: [], length: 0, index: 0, cursor: 0};
      const completed = state as {phase: string; result?: string[]} | undefined;
      const result = completed?.phase === "result" ? completed.result!
        : await canonicalizeGuestLocales(locales, executionBudget, context, state as LocaleListState | undefined);
      if (frame !== undefined) frame.state = {phase: "result", result};
      const release = retainValues(executionBudget, () => [result]);
      try {return allocateIntrinsicData(result, executionBudget);}
      catch (error) {
        if (frame !== undefined && isFatalSandboxError(error) && (error.budget === "stringLength" || error.budget === "arrayLength"))
          resumableBudgetErrors.add(error);
        throw error;
      } finally {release();}
    },
    supportedValuesOf: async ([key], context) => {
      const executionBudget = budget.forExecution(context?.execution?.budget ?? budget);
      const frame = context?.reflectionFrame;
      const state = (frame?.state ?? {phase: "convert", index: 0}) as {phase: string; index: number; text?: string; result?: string[]};
      if (frame !== undefined) frame.state = state;
      const release = retainValues(executionBudget, () => [state]);
      try {
        if (state.phase === "convert") {
          const primitive = key !== null && typeof key === "object"
            ? await objectToPrimitive(key, executionBudget, context, new Set(), "string", false,
              frame === undefined ? undefined : frame.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : key;
          if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
          if (typeof primitive === "function") throw new TypeError("Expected a sandbox value.");
          state.text = String(primitive);
          if (frame !== undefined) delete frame.conversion;
          state.phase = "admit";
        }
        if (state.phase === "admit") {
          try {executionBudget.allocateString(state.text!);}
          catch (error) {
            if (frame !== undefined && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
            throw error;
          }
          state.phase = "scan";
        }
        while (state.index < state.text!.length) {executionBudget.visitNode(); state.index++;}
        if (state.result === undefined) {
          let values = supportedValuesOf(state.text as Parameters<typeof supportedValuesOf>[0]);
          // ECMA-402's calendar table excludes these older ICU calendar types.
          if (state.text === "calendar") values = values.filter(value => value !== "islamic" && value !== "islamic-rgsa");
          if (state.text === "currency") values.push(...currencies);
          if (state.text === "unit") values.push("microsecond", "nanosecond");
          if (state.text === "timeZone") {
            values.push("UTC");
            for (let offset = -14; offset <= 12; offset++) {
              if (offset !== 0) values.push(`Etc/GMT${offset > 0 ? "+" : ""}${offset}`);
            }
          }
          state.result = state.text === "unit" || state.text === "timeZone" || state.text === "currency" ? [...new Set(values)].sort() : values;
        }
        try {return allocateIntrinsicData(state.result, executionBudget);}
        catch (error) {
          if (frame !== undefined && isFatalSandboxError(error) && (error.budget === "stringLength" || error.budget === "arrayLength"))
            resumableBudgetErrors.add(error);
          throw error;
        }
      } finally { release(); }
    }
  };
  const intl = createIntrinsicObject();
  const locale = createLocaleConstructor(budget);
  const collator = createCollatorConstructor(budget);
  const numberFormat = createNumberFormatConstructor(budget);
  const listFormat = createListFormatConstructor(budget);
  const relativeTimeFormat = createRelativeTimeFormatConstructor(budget);
  const displayNames = createDisplayNamesConstructor(budget);
  const dateTimeFormat = createDateTimeFormatConstructor(budget, now);
  const pluralRules = createPluralRulesConstructor(budget);
  const segmenter = createSegmenterConstructor(budget);
  const durationFormat = createDurationFormatConstructor(budget);
  Object.defineProperty(intl, "Locale", { value: locale, writable: true, configurable: true });
  Object.defineProperty(intl, "Collator", { value: collator, writable: true, configurable: true });
  Object.defineProperty(intl, "NumberFormat", { value: numberFormat, writable: true, configurable: true });
  Object.defineProperty(intl, "ListFormat", { value: listFormat, writable: true, configurable: true });
  Object.defineProperty(intl, "RelativeTimeFormat", { value: relativeTimeFormat, writable: true, configurable: true });
  Object.defineProperty(intl, "DisplayNames", { value: displayNames, writable: true, configurable: true });
  Object.defineProperty(intl, "DateTimeFormat", { value: dateTimeFormat, writable: true, configurable: true });
  Object.defineProperty(intl, "PluralRules", { value: pluralRules, writable: true, configurable: true });
  Object.defineProperty(intl, "Segmenter", { value: segmenter, writable: true, configurable: true });
  Object.defineProperty(intl, "DurationFormat", { value: durationFormat, writable: true, configurable: true });
  for (const [name, call] of Object.entries(methods)) {
    const closure = createSandboxClosure({ guest: true, sandbox: true, name, length: 1, call });
    if (name === "getCanonicalLocales" || name === "supportedValuesOf") reflectionMethods.set(closure, `Intl.${name}`);
    Object.defineProperty(intl, name, { value: closure, writable: true, configurable: true });
  }
  Object.defineProperty(intl, Symbol.toStringTag, { value: "Intl", configurable: true });
  registerBuiltinIdentities(budget, { Intl: intl });
  for (const constructor of [locale, collator, numberFormat, listFormat, relativeTimeFormat, displayNames, dateTimeFormat, pluralRules, segmenter, durationFormat]) {
    const prototype = constructor.properties!.prototype as SandboxObject;
    for (const owner of [prototype, constructor.properties!])
      for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(owner)))
        for (const closure of [descriptor.value, ...retainedAccessorClosures(descriptor)])
          if (isSandboxClosure(closure)) registerIntrinsicFunction(budget, closure);
    registerIntrinsicObject(budget, prototype);
  }
  for (const name of Object.keys(methods)) registerIntrinsicFunction(budget, intl[name] as ReturnType<typeof createSandboxClosure>);
  registerIntrinsicObject(budget, intl);
  return intl;
}
