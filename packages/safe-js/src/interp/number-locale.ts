import type {PropertyOperationState} from "./property-operation-state.js";
import type { Budget } from "./budget.js";
import { createNumberFormatter, numberFormatterOptions, numberFormatterResult } from "./numberformat-backend.js";
import { canonicalizeGuestLocales, convertIntlOption, intlOptionsObject, readIntlProperty, type IntlOptionState, type LocaleListState } from "./intl-options.js";
import { retainValues } from "./resources.js";
import { sandboxString } from "./string-coercion.js";
import { readIntlDigitOptions, type IntlDigitOptionsState } from "./intl-digit-options.js";
import type { SandboxCallContext, SandboxValue } from "./values.js";

const numberOptions = [
  ["localeMatcher", ["lookup", "best fit"]], ["numberingSystem", "unicodeType"],
  ["style", ["decimal", "percent", "currency", "unit"]], ["currency", undefined],
  ["currencyDisplay", ["code", "symbol", "narrowSymbol", "name"]], ["currencySign", ["standard", "accounting"]],
  ["unit", undefined], ["unitDisplay", ["short", "narrow", "long"]],
  ["notation", ["standard", "scientific", "engineering", "compact"]],
  ["compactDisplay", ["short", "long"]], ["useGrouping", ["min2", "auto", "always", "true", "false"]],
  ["signDisplay", ["auto", "never", "always", "exceptZero", "negative"]]
] as const;

export type NumberFormatOptionsState = {
  phase: "init" | "step" | "get" | "convert" | "digits" | "validate"; index: number;
  options: Record<string, string | number | boolean>; input?: SandboxValue; current?: SandboxValue;
  property?: PropertyOperationState; option?: IntlOptionState; digits?: IntlDigitOptionsState;
};

export async function readNumberFormatOptions(inputValue: SandboxValue, locales: string[], budget: Budget, context?: SandboxCallContext,
  state: NumberFormatOptionsState = {phase: "init", index: 0, options: Object.create(null)}): Promise<Record<string, string | number | boolean>> {
  const {options} = state;
  const release = retainValues(budget, () => [inputValue, locales, state]);
  try {
    if (state.phase === "init") {state.input = intlOptionsObject(inputValue, budget); state.phase = "step";}
    while (state.index < numberOptions.length) {
      if (state.phase === "digits") {
        const style = options.style ?? "decimal", notation = options.notation ?? "standard";
        let minimum = 0, maximum = style === "percent" ? 0 : 3;
        if (style === "currency" && notation === "standard") {
          const currencyDefaults = numberFormatterOptions(createNumberFormatter("en", {style: "currency", currency: options.currency as string}));
          minimum = currencyDefaults.minimumFractionDigits as number; maximum = currencyDefaults.maximumFractionDigits as number;
        }
        Object.assign(options, await readIntlDigitOptions(state.input, {minimum, maximum, notation: notation as string}, budget, context,
          state.digits ??= {phase: "step", index: 0, options: Object.create(null), digits: Object.create(null)}));
        delete state.digits; state.phase = "validate";
      }
      if (state.phase === "validate") {
        // Validate rounding combinations before any later guest option access.
        createNumberFormatter(locales, options); state.phase = "step";
      }
      const [key, type] = numberOptions[state.index];
      if (state.phase === "step") {budget.visitNode(); state.phase = "get";}
      if (state.phase === "get") {
        state.current = await readIntlProperty(state.input, key, budget, context, state.property ??= {phase: "init"});
        delete state.property; state.phase = "convert";
      }
      if (state.current !== undefined) {
        if (key === "useGrouping" && (state.current === true || !state.current)) options[key] = Boolean(state.current);
        else if (type !== undefined) options[key] = await convertIntlOption(state.current, key, type, budget, context,
          undefined, state.option ??= {cursor: 0});
        else {
          const option = state.option ??= {cursor: 0};
          option.text ??= await sandboxString(state.current, budget, context, new Set(),
            option.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
          delete option.conversion;
          while (option.cursor < option.text.length) {budget.visitNode(); option.cursor++;}
          options[key] = option.text;
        }
      }
      if (key === "currency") {
        const currency = options.currency as string | undefined;
        if (currency === undefined) {if (options.style === "currency") throw new TypeError("Currency formatting requires a currency.");}
        else if (currency.length !== 3 || ![...currency].every(char => char >= "A" && char <= "Z" || char >= "a" && char <= "z"))
          throw new RangeError("Invalid currency code.");
      }
      if (key === "unit") {
        if (options.unit === undefined) {if (options.style === "unit") throw new TypeError("Unit formatting requires a unit.");}
        else createNumberFormatter("en", {style: "unit", unit: options.unit as string});
      }
      delete state.current; delete state.option; state.index++; state.phase = state.index === 9 ? "digits" : "step";
    }
    return options;
  } finally { release(); }
}

export async function formatNumberLocale(value: number | bigint, args: readonly SandboxValue[], budget: Budget, context?: SandboxCallContext): Promise<string> {
  const frame = context?.reflectionFrame;
  const state = (frame?.state ?? {phase: "locales", index: 0}) as {
    phase: "locales" | "options" | "format"; index: number;
    locales?: LocaleListState; options?: NumberFormatOptionsState;
  };
  if (frame !== undefined) frame.state = state as unknown as SandboxValue;
  const release = retainValues(budget, () => [value, state]);
  const allocation = {};
  try {
    if (state.phase === "locales") {
      await canonicalizeGuestLocales(args[0], budget, context,
        state.locales ??= {phase: "init", locales: [], length: 0, index: 0, cursor: 0});
      state.phase = "options";
    }
    if (state.phase === "options") {
      await readNumberFormatOptions(args[1], state.locales!.locales, budget, context,
        state.options ??= {phase: "init", index: 0, options: Object.create(null)});
      state.phase = "format";
    }
    const size = typeof value === "bigint" ? value.toString(16).length * 4 : 64;
    while (state.index < size) {budget.visitNode(); state.index++;}
    budget.setRetainedDataUsage(allocation, size);
    const formatter = createNumberFormatter(state.locales!.locales, state.options!.options);
    return budget.allocateString(numberFormatterResult(formatter, "format", [value]) as string);
  } finally {
    budget.setRetainedDataUsage(allocation, 0);
    release();
  }
}
