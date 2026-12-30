import type { Budget } from "./budget.js";
import { convertIntlOption, intlOptionsObject, readIntlProperty, type IntlOptionState } from "./intl-options.js";
import { resolveDurationLocale } from "./intl-duration-locale.js";
import { sandboxNumber, type PrimitiveConversionState } from "./string-coercion.js";
import { retainValues } from "./resources.js";
import type {PropertyOperationState} from "./property-operation-state.js";
import {temporalDurationFieldNames} from "./temporal-duration.js";
import type { SandboxCallContext, SandboxValue } from "./values.js";

export const durationOptionKeys = ["localeMatcher", "numberingSystem", "style", ...temporalDurationFieldNames.flatMap(unit => [unit, `${unit}Display`]), "fractionalDigits"];
export type DurationOptionsState = {
  phase: "init" | "step" | "get" | "convert" | "done"; index: number; input?: SandboxValue;
  converted: Record<string,string>; units: Record<string,{style:string;display:string}>; previous: string;
  locale?: ReturnType<typeof resolveDurationLocale>; style?: string; unitStyle?: string; defaultDisplay?: string; fractionalDigits?: number;
  current?: SandboxValue; property?: PropertyOperationState; option?: IntlOptionState; conversion?: PrimitiveConversionState;
};

export async function readDurationOptions(value: SandboxValue, locales: string[], budget: Budget, context?: SandboxCallContext,
  state: DurationOptionsState = {phase:"init", index:0, converted:{}, units:{}, previous:""}) {
  const release = retainValues(budget, () => [value, locales, state]);
  try {
    if (state.phase === "init") {
      if (value !== undefined && (value === null || typeof value !== "object")) throw new TypeError("DurationFormat options must be an object.");
      state.input = intlOptionsObject(value, budget); state.phase = "step";
    }
    while (state.index < durationOptionKeys.length) {
      const key = durationOptionKeys[state.index]!;
      if (state.phase === "step") {budget.visitNode(); state.phase = "get";}
      if (state.phase === "get") {
        state.current = await readIntlProperty(state.input, key, budget, context, state.property ??= {phase:"init"});
        delete state.property; state.phase = "convert";
      }
      const raw = state.current;
      if (state.index < 2) {
        if (raw !== undefined) state.converted[key] = await convertIntlOption(raw, key,
          state.index === 0 ? ["lookup","best fit"] : "unicodeType", budget, context, undefined, state.option ??= {cursor:0}) as string;
        if (state.index === 1) state.locale = resolveDurationLocale(locales, {
          localeMatcher:state.converted.localeMatcher as "lookup" | "best fit" | undefined, numberingSystem:state.converted.numberingSystem
        });
      } else if (key === "style") {
        state.style = raw === undefined ? "short" : await convertIntlOption(raw, key, ["long","short","narrow","digital"], budget, context,
          undefined, state.option ??= {cursor:0}) as string;
      } else if (key === "fractionalDigits") {
        if (raw !== undefined) {
          const number = await sandboxNumber(raw, budget, context, false, state.conversion ??= {phase:"exotic-get",index:0,hook:undefined});
          if (Number.isNaN(number) || number < 0 || number > 9) throw new RangeError("Invalid duration fractionalDigits.");
          state.fractionalDigits = Math.floor(number) || 0;
        }
      } else {
        const unit = temporalDurationFieldNames[Math.floor((state.index - 3) / 2)]!;
        if ((state.index - 3) % 2 === 0) {
          const style = raw === undefined ? undefined : await convertIntlOption(raw, key, durationUnitStyles(unit), budget, context,
            undefined, state.option ??= {cursor:0}) as string;
          const defaults = durationUnitDefaults(unit, state.style!, state.previous, style);
          state.unitStyle = defaults.style; state.defaultDisplay = defaults.defaultDisplay;
        } else {
          const display = raw === undefined ? state.defaultDisplay! : await convertIntlOption(raw, key, ["always","auto"], budget, context,
            undefined, state.option ??= {cursor:0}) as string;
          state.units[unit] = finishDurationUnit(unit, state.previous, state.unitStyle!, display);
          if (["hours","minutes","seconds","milliseconds","microseconds"].includes(unit)) state.previous = state.units[unit]!.style;
          delete state.unitStyle; delete state.defaultDisplay;
        }
      }
      delete state.current; delete state.option; delete state.conversion;
      state.index++; state.phase = "step";
    }
    state.phase = "done";
    return {...state.locale!, style:state.style!, units:state.units, ...(state.fractionalDigits === undefined ? {} : {fractionalDigits:state.fractionalDigits})};
  } finally {release();}
}

function durationUnitStyles(unit: string): string[] {
  const subsecond = ["milliseconds", "microseconds", "nanoseconds"].includes(unit);
  const clock = ["hours", "minutes", "seconds"].includes(unit);
  return ["long", "short", "narrow", ...(clock || subsecond ? ["numeric"] : []), ...(clock ? ["2-digit"] : [])];
}

function durationUnitDefaults(unit: string, base: string, previous: string, style: string | undefined) {
  const subsecond = ["milliseconds", "microseconds", "nanoseconds"].includes(unit);
  const clock = ["hours", "minutes", "seconds"].includes(unit);
  let defaultDisplay = "always";
  if (style === undefined) {
    if (base === "digital") {
      style = clock || subsecond ? "numeric" : "short";
      if (!clock) defaultDisplay = "auto";
    } else if (["numeric", "2-digit", "fractional"].includes(previous)) {
      style = "numeric";
      if (unit !== "minutes" && unit !== "seconds") defaultDisplay = "auto";
    } else {style = base; defaultDisplay = "auto";}
  }
  if (style === "numeric" && subsecond) {style = "fractional"; defaultDisplay = "auto";}
  return {style,defaultDisplay};
}

function finishDurationUnit(unit: string, previous: string, style: string, display: string) {
  if (display === "always" && style === "fractional" || previous === "fractional" && style !== "fractional" ||
      ["numeric", "2-digit"].includes(previous) && !["numeric", "2-digit", "fractional"].includes(style))
    throw new RangeError("Incompatible duration unit style or display.");
  if (["minutes", "seconds"].includes(unit) && ["numeric", "2-digit"].includes(previous)) style = "2-digit";
  return {style,display};
}

export async function readDurationUnitOptions(input: SandboxValue, unit: string, base: string, previous: string, budget: Budget, context?: SandboxCallContext) {
  let raw: SandboxValue;
  let style: string | undefined;
  const release = retainValues(budget, () => [input, raw, style]);
  try {
    raw = await readIntlProperty(input, unit, budget, context);
    style = raw === undefined ? undefined : await convertIntlOption(raw, unit, durationUnitStyles(unit), budget, context) as string;
    const defaults = durationUnitDefaults(unit, base, previous, style);
    style = defaults.style;
    raw = await readIntlProperty(input, `${unit}Display`, budget, context);
    const display = raw === undefined ? defaults.defaultDisplay
      : await convertIntlOption(raw, `${unit}Display`, ["always", "auto"], budget, context) as string;
    return finishDurationUnit(unit, previous, style, display);
  } finally {release();}
}
