import type { Budget } from "./budget.js";
import { convertIntlOption, readIntlProperty, type IntlOptionState } from "./intl-options.js";
import type {PropertyOperationState} from "./property-operation-state.js";
import { retainValues } from "./resources.js";
import { sandboxNumber, type PrimitiveConversionState } from "./string-coercion.js";
import type { SandboxCallContext, SandboxValue } from "./values.js";

const roundingIncrements = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000];
const digitReads = ["minimumIntegerDigits", "minimumFractionDigits", "maximumFractionDigits", "minimumSignificantDigits", "maximumSignificantDigits", "roundingIncrement"] as const;
const roundingOptions = [
  ["roundingMode", ["ceil", "floor", "expand", "trunc", "halfCeil", "halfFloor", "halfExpand", "halfTrunc", "halfEven"]],
  ["roundingPriority", ["auto", "morePrecision", "lessPrecision"]],
  ["trailingZeroDisplay", ["auto", "stripIfInteger"]]
] as const;

export type IntlDigitOptionsState = {
  phase: "step" | "get" | "convert"; index: number;
  options: Record<string, string | number | boolean>; digits: Record<string, SandboxValue>;
  current?: SandboxValue; property?: PropertyOperationState; conversion?: PrimitiveConversionState; option?: IntlOptionState;
  minimum?: number; maximum?: number;
};

export async function readIntlDigitOptions(input: SandboxValue, defaults: { minimum: number; maximum: number; notation: string }, budget: Budget, context?: SandboxCallContext,
  state: IntlDigitOptionsState = {phase: "step", index: 0, options: Object.create(null), digits: Object.create(null)}): Promise<Record<string, string | number | boolean>> {
  const {options, digits} = state;
  const release = retainValues(budget, () => [input, state]);
  const numberOption = async (raw: SandboxValue, key: string, minimum: number, maximum: number, fallback?: number): Promise<number | undefined> => {
    if (raw === undefined) return fallback;
    const number = await sandboxNumber(raw, budget, context, false,
      state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
    delete state.conversion;
    if (!Number.isFinite(number) || number < minimum || number > maximum) throw new RangeError(`Invalid ${key} option.`);
    return Math.floor(number);
  };
  try {
    while (state.index < 9) {
      const key = state.index < 6 ? digitReads[state.index] : roundingOptions[state.index - 6][0];
      if (state.phase === "step") {budget.visitNode(); state.phase = "get";}
      if (state.phase === "get") {
        state.current = await readIntlProperty(input, key, budget, context, state.property ??= {phase: "init"});
        delete state.property; state.phase = "convert";
      }
      if (state.index === 0) options.minimumIntegerDigits = (await numberOption(state.current, key, 1, 21, 1))!;
      else if (state.index < 5) digits[key] = state.current;
      else if (state.index === 5) {
        const increment = (await numberOption(state.current, key, 1, 5000, 1))!;
        if (!roundingIncrements.includes(increment)) throw new RangeError("Invalid roundingIncrement option.");
        options.roundingIncrement = increment;
      } else if (state.current !== undefined) options[key] = await convertIntlOption(state.current, key,
        roundingOptions[state.index - 6][1], budget, context, undefined, state.option ??= {cursor: 0});
      delete state.current; delete state.option; state.index++; state.phase = "step";
    }
    const priority = options.roundingPriority ?? "auto";
    const hasSignificant = digits.minimumSignificantDigits !== undefined || digits.maximumSignificantDigits !== undefined;
    const hasFraction = digits.minimumFractionDigits !== undefined || digits.maximumFractionDigits !== undefined;
    const needSignificant = priority !== "auto" || hasSignificant;
    const needFraction = priority !== "auto" || !(hasSignificant || !hasFraction && defaults.notation === "compact");
    if (state.index === 9) {
      if (needSignificant) options.minimumSignificantDigits = (await numberOption(digits.minimumSignificantDigits, "minimumSignificantDigits", 1, 21, 1))!;
      state.index++;
    }
    if (state.index === 10) {
      if (needSignificant) options.maximumSignificantDigits = (await numberOption(digits.maximumSignificantDigits, "maximumSignificantDigits", options.minimumSignificantDigits as number, 21, 21))!;
      state.index++;
    }
    if (state.index === 11) {
      if (needFraction) state.minimum = await numberOption(digits.minimumFractionDigits, "minimumFractionDigits", 0, 100);
      state.index++;
    }
    if (state.index === 12) {
      if (needFraction) state.maximum = await numberOption(digits.maximumFractionDigits, "maximumFractionDigits", 0, 100);
      state.index++;
    }
    if (needFraction) {
      let minimum = state.minimum, maximum = state.maximum;
      const maximumDefault = options.roundingIncrement !== 1 ? defaults.minimum : defaults.maximum;
      if (minimum === undefined && maximum === undefined) {minimum = defaults.minimum; maximum = maximumDefault;}
      else if (minimum === undefined) minimum = Math.min(defaults.minimum, maximum!);
      else if (maximum === undefined) maximum = Math.max(maximumDefault, minimum);
      if (minimum > maximum!) throw new RangeError("minimumFractionDigits exceeds maximumFractionDigits.");
      options.minimumFractionDigits = minimum; options.maximumFractionDigits = maximum!;
    }
    return options;
  } finally { release(); }
}
