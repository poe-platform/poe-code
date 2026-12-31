import { rejectNonIanaTimeZone } from "./time-zone-identifier.js";
import {dateTimeFormatLocales} from "./intl-locale.js";
import {createCalendarDateTimeFormat,needsCalendarFormatAtTime} from "./datetimeformat-calendar.js";
import type {PropertyOperationState} from "./property-operation-state.js";
import { isFatalSandboxError, resumableBudgetErrors, type Budget } from "./budget.js";
import { canonicalizeIntlOffsetZone } from "./intl-offset-zone.js";
import { canonicalizeGuestLocales, convertIntlOption, intlOptionsObject, readIntlProperty, type IntlOptionType, type LocaleListState, type IntlOptionState } from "./intl-options.js";
import { retainValues } from "./resources.js";
import { sandboxNumber, type PrimitiveConversionState } from "./string-coercion.js";
import type { SandboxCallContext, SandboxValue } from "./values.js";

const NativeDateTimeFormat = Intl.DateTimeFormat;
// ECMA-402 CreateDateTimeFormat: resolution options, zone, components, styles.
// Read and validate each property before touching the next guest property.
export const dateTimeOptions: ReadonlyArray<readonly [string, IntlOptionType | "number" | "zone"]> = [
  ["localeMatcher", ["lookup", "best fit"]],
  ["calendar", "unicodeType"],
  ["numberingSystem", "unicodeType"],
  ["hour12", "boolean"],
  ["hourCycle", ["h11", "h12", "h23", "h24"]],
  ["timeZone", "zone"],
  ["weekday", ["narrow", "short", "long"]],
  ["era", ["narrow", "short", "long"]],
  ["year", ["2-digit", "numeric"]],
  ["month", ["2-digit", "numeric", "narrow", "short", "long"]],
  ["day", ["2-digit", "numeric"]],
  ["dayPeriod", ["narrow", "short", "long"]],
  ["hour", ["2-digit", "numeric"]],
  ["minute", ["2-digit", "numeric"]],
  ["second", ["2-digit", "numeric"]],
  ["fractionalSecondDigits", "number"],
  ["timeZoneName", ["short", "long", "shortOffset", "longOffset", "shortGeneric", "longGeneric"]],
  ["formatMatcher", ["basic", "best fit"]],
  ["dateStyle", ["full", "long", "medium", "short"]],
  ["timeStyle", ["full", "long", "medium", "short"]]
];

export type DateTimeOptionsState = {
  phase: string; index: number; options: Record<string, string | number | boolean>;
  input?: SandboxValue; current?: SandboxValue; property?: PropertyOperationState;
  conversion?: PrimitiveConversionState; option?: IntlOptionState;
};

export async function readDateTimeFormatOptions(
  input: SandboxValue,
  budget: Budget,
  context?: SandboxCallContext,
  rejectTimeZone = false,
  state: DateTimeOptionsState = {phase: "init", index: 0, options: Object.create(null)}
): Promise<Record<string, string | number | boolean>> {
  const release = retainValues(budget, () => [input, state]);
  try {
    if (state.phase === "init") {
      state.input = intlOptionsObject(input, budget);
      state.phase = "step";
    }
    while (state.index < dateTimeOptions.length) {
      const [key, type] = dateTimeOptions[state.index];
      if (state.phase === "step") {budget.visitNode(); state.phase = "get";}
      if (state.phase === "get") {
        state.current = await readIntlProperty(state.input, key, budget, context, state.property ??= {phase: "init"});
        delete state.property;
        state.phase = "convert";
      }
      const value = state.current;
      if (value !== undefined) {
        if (key === "timeZone" && rejectTimeZone)
          throw new TypeError("ZonedDateTime locale formatting does not accept timeZone.");
        if (type === "number") {
          const number = await sandboxNumber(value, budget, context, false,
            state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
          if (!Number.isFinite(number) || number < 1 || number > 3)
            throw new RangeError("fractionalSecondDigits must be between 1 and 3.");
          state.options[key] = Math.floor(number);
        } else if (type === "zone") {
          const text = await convertIntlOption(value, key, undefined, budget, context, undefined,
            state.option ??= {cursor: 0}) as string;
          // Validate before accessing later guest options, independently of
          // host ICU support for fixed-offset identifiers.
          const offset = canonicalizeIntlOffsetZone(text);
          if (offset === undefined) {
            rejectNonIanaTimeZone(text);
            new NativeDateTimeFormat("en", { timeZone: text });
          }
          state.options[key] = offset ?? text;
        } else state.options[key] = await convertIntlOption(value, key, type, budget, context, undefined, state.option ??= {cursor: 0});
      }
      delete state.current;
      delete state.conversion;
      delete state.option;
      state.index++;
      state.phase = "step";
    }
    if (typeof state.options.calendar === "string" && ["islamic", "islamic-rgsa"].includes(state.options.calendar.toLowerCase()))
      delete state.options.calendar;
    return state.options;
  } finally { release(); }
}

export async function formatDateLocale(
  name: string,
  time: number,
  args: readonly SandboxValue[],
  budget: Budget,
  context?: SandboxCallContext
): Promise<string> {
  const frame = context?.reflectionFrame;
  const state = (frame === undefined ? {phase: "step", time} : frame.state ??= {phase: "step", time}) as {
    phase: string; time: number; result?: string; locales?: LocaleListState; options?: DateTimeOptionsState;
  };
  const release = retainValues(budget, () => [state]);
  try {
    if (state.phase === "step") {budget.visitNode(); state.phase = "locales";}
    if (Number.isNaN(state.time) && state.phase !== "result") {state.result = "Invalid Date"; state.phase = "result";}
    if (state.phase === "locales") {
      await canonicalizeGuestLocales(args[0], budget, context,
        state.locales ??= {phase: "init", locales: [], length: 0, index: 0, cursor: 0});
      state.phase = "options";
    }
    if (state.phase === "options") {
      const locales = state.locales!.locales;
      const options = await readDateTimeFormatOptions(args[1], budget, context, false,
        state.options ??= {phase: "init", index: 0, options: Object.create(null)});
      const date = name !== "toLocaleTimeString";
      const clock = name !== "toLocaleDateString";
      if (options.dateStyle !== undefined || options.timeStyle !== undefined) {
        if (!date && options.dateStyle !== undefined || !clock && options.timeStyle !== undefined)
          throw new TypeError("Date/time style is incompatible with this locale method.");
      } else {
        const hasDate = date && ["weekday", "year", "month", "day"].some(key => options[key] !== undefined);
        const hasTime = clock && ["dayPeriod", "hour", "minute", "second", "fractionalSecondDigits"].some(key => options[key] !== undefined);
        if (!hasDate && !hasTime) {
          if (date) for (const key of ["year", "month", "day"]) options[key] = "numeric";
          if (clock) for (const key of ["hour", "minute", "second"]) options[key] = "numeric";
        }
      }
      const formatter = new NativeDateTimeFormat(dateTimeFormatLocales(locales, options), options as Intl.DateTimeFormatOptions);
      state.result = needsCalendarFormatAtTime({...formatter.resolvedOptions()},state.time)
        ? createCalendarDateTimeFormat(locales,options).format(state.time) : formatter.format(state.time);
      delete state.locales; delete state.options;
      state.phase = "result";
    }
    return budget.allocateString(state.result!);
  } catch (error) {
    if (frame?.state === state && state.phase === "result" && isFatalSandboxError(error) && error.budget === "stringLength")
      resumableBudgetErrors.add(error);
    throw error;
  } finally { release(); }
}
