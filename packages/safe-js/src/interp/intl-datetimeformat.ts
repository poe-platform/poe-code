import type { SandboxClosure, SandboxObject, SandboxValue } from "./values.js";
import { Intl as BackendIntl, Temporal as Backend } from "../intl-data/dist/temporal-engine.js";
import { isSandboxTemporalInstant, temporalInstantEpoch } from "./temporal-instant.js";
import { isSandboxTemporalPlainTime, temporalPlainTimeFields } from "./temporal-plain-time.js";
import { isSandboxTemporalPlainDateTime, temporalPlainDateTimeFields } from "./temporal-plain-date-time.js";
import { isSandboxTemporalPlainDate, temporalPlainDateFields } from "./temporal-plain-date.js";
import { isSandboxTemporalPlainMonthDay, temporalPlainMonthDayFields } from "./temporal-plain-month-day.js";
import { isSandboxTemporalPlainYearMonth, temporalPlainYearMonthFields } from "./temporal-plain-year-month.js";
import { isSandboxTemporalZonedDateTime } from "./temporal-zoned-date-time.js";

import { recoverMissingIsoMonth } from "./intl-iso-month.js";
import {prepareDateTimeFormat} from "./intl-locale.js";
import {createCalendarDateTimeFormat, needsCalendarFormat, needsCalendarFormatAtTime, outsideDateRange} from "./datetimeformat-calendar.js";

const NativeDateTimeFormat = Intl.DateTimeFormat;
const resolvedOptions = NativeDateTimeFormat.prototype.resolvedOptions;
const format = Object.getOwnPropertyDescriptor(NativeDateTimeFormat.prototype, "format")!.get!;
const methods = {
  formatToParts: NativeDateTimeFormat.prototype.formatToParts,
  formatRange: NativeDateTimeFormat.prototype.formatRange,
  formatRangeToParts: NativeDateTimeFormat.prototype.formatRangeToParts
};
export type DateTimeFormatOptions = Record<string, string | number | boolean>;
const states = new WeakMap<object, { native: Intl.DateTimeFormat; options: DateTimeFormatOptions; requestedOptions?: DateTimeFormatOptions; format?: SandboxClosure }>();

export function createSandboxDateTimeFormat(locales: string | string[], options: DateTimeFormatOptions, restoring = false, requestedOptions?: DateTimeFormatOptions): SandboxObject {
  const input = { ...options };
  // Resolved hour12 is derived from hourCycle. Reapplying it as a caller option
  // overrides the saved cycle with the locale's default h12/h23 alternative.
  if (restoring) delete input.hour12;
  else if (typeof input.calendar === "string" && ["islamic", "islamic-rgsa"].includes(input.calendar.toLowerCase())) delete input.calendar;
  const native = new NativeDateTimeFormat(restoring ? locales : prepareDateTimeFormat(locales, input), input);
  const value = Object.create(null) as SandboxObject;
  // Older ICU formatters replace named aliases with primary identifiers.
  // Resolve casing with the same IANA identifier rules as Temporal instead.
  const resolved = { ...Reflect.apply(resolvedOptions, native, []) };
  if (typeof input.timeZone === "string") resolved.timeZone = new Backend.ZonedDateTime(0n, input.timeZone).timeZoneId;
  states.set(value, { native, options: resolved,
    ...(!restoring ? { requestedOptions: { ...options } } : requestedOptions === undefined ? {} : { requestedOptions: { ...requestedOptions } }) });
  return value;
}

export function isSandboxDateTimeFormat(value: unknown): value is SandboxObject {
  return typeof value === "object" && value !== null && states.has(value);
}

export function dateTimeFormatState(value: unknown) {
  if (!isSandboxDateTimeFormat(value)) throw new TypeError("Intl.DateTimeFormat requires a DateTimeFormat receiver.");
  return states.get(value)!;
}

export function isTemporalDateTimeInput(value: unknown): boolean {
  return isSandboxTemporalInstant(value) || isSandboxTemporalPlainTime(value) || isSandboxTemporalPlainDateTime(value) || isSandboxTemporalPlainDate(value) || isSandboxTemporalPlainMonthDay(value) || isSandboxTemporalPlainYearMonth(value) || isSandboxTemporalZonedDateTime(value);
}

export function formatDateTimeValue(receiver: unknown, method: "format" | keyof typeof methods, values: SandboxValue[]): SandboxValue {
  const state = dateTimeFormatState(receiver);
  const { native } = state;
  if (values.some(isSandboxTemporalZonedDateTime))
    throw new TypeError("Intl.DateTimeFormat cannot format ZonedDateTime values; use toLocaleString instead.");
  if (values.some(isTemporalDateTimeInput)) {
    const plain = isSandboxTemporalPlainTime(values[0]);
    const dateTime = isSandboxTemporalPlainDateTime(values[0]);
    const date = isSandboxTemporalPlainDate(values[0]);
    const monthDay = isSandboxTemporalPlainMonthDay(values[0]);
    const yearMonth = isSandboxTemporalPlainYearMonth(values[0]);
    const matches = yearMonth ? isSandboxTemporalPlainYearMonth : monthDay ? isSandboxTemporalPlainMonthDay : date ? isSandboxTemporalPlainDate : dateTime ? isSandboxTemporalPlainDateTime : plain ? isSandboxTemporalPlainTime : isSandboxTemporalInstant;
    if (values.some(value => !matches(value)))
      throw new TypeError("DateTimeFormat ranges require matching Temporal types.");
    const options: DateTimeFormatOptions = { ...(state.requestedOptions ?? state.options), timeZone: state.options.timeZone };
    if (state.options.hourCycle !== undefined) {
      delete options.hour12;
      options.hourCycle = state.options.hourCycle;
    }
    const locales = prepareDateTimeFormat(state.options.locale as string, options);
    if (plain) {
      const hasTime = ["dayPeriod", "hour", "minute", "second", "fractionalSecondDigits"].some(key => options[key] !== undefined);
      const hasDate = ["weekday", "year", "month", "day"].some(key => options[key] !== undefined);
      if (options.timeStyle === undefined && (options.dateStyle !== undefined || hasDate && !hasTime))
        throw new TypeError("PlainTime formatting requires time components.");
      for (const key of ["weekday", "era", "year", "month", "day", "dateStyle"]) delete options[key];
    }
    let calendarFormat = false;
    const converted = values.map(value => {
      if (yearMonth) {
        const fields = temporalPlainYearMonthFields(value);
        calendarFormat ||= outsideDateRange(fields) || needsCalendarFormat(state.options.calendar as string,fields);
        return new Backend.PlainYearMonth(fields.isoYear, fields.isoMonth, fields.calendar, fields.isoDay);
      }
      if (monthDay) {
        const fields = temporalPlainMonthDayFields(value);
        calendarFormat ||= outsideDateRange(fields) || needsCalendarFormat(state.options.calendar as string,fields);
        return new Backend.PlainMonthDay(fields.isoMonth, fields.isoDay, fields.calendar, fields.isoYear);
      }
      if (date) {
        const fields = temporalPlainDateFields(value);
        calendarFormat ||= outsideDateRange(fields) || needsCalendarFormat(state.options.calendar as string,fields);
        return new Backend.PlainDate(fields.isoYear, fields.isoMonth, fields.isoDay, fields.calendar);
      }
      if (dateTime) {
        const fields = temporalPlainDateTimeFields(value);
        calendarFormat ||= outsideDateRange(fields) || needsCalendarFormat(state.options.calendar as string,fields);
        return new Backend.PlainDateTime(fields.isoYear, fields.isoMonth, fields.isoDay,
          fields.hour, fields.minute, fields.second, fields.millisecond, fields.microsecond, fields.nanosecond, fields.calendar);
      }
      if (plain) return Backend.PlainTime.from(temporalPlainTimeFields(value));
      const instant = new Backend.Instant(temporalInstantEpoch(value));
      calendarFormat ||= needsCalendarFormatAtTime(state.options, instant.epochMilliseconds);
      return instant;
    });
    const formatter = calendarFormat ? createCalendarDateTimeFormat(locales, options)
      : new BackendIntl.DateTimeFormat(locales, options as Intl.DateTimeFormatOptions);
    const result = Reflect.apply(formatter[method], formatter, converted);
    if (calendarFormat) return result;
    return recoverMissingIsoMonth(result, state.options.locale as string,
      { ...options, ...(!isSandboxTemporalInstant(values[0]) ? { timeZone: "UTC" } : {}) }, method, () => values.map(value => {
        if (isSandboxTemporalInstant(value)) return new Backend.Instant(temporalInstantEpoch(value)).epochMilliseconds;
        const fields = yearMonth ? temporalPlainYearMonthFields(value) : monthDay ? temporalPlainMonthDayFields(value) :
          date ? temporalPlainDateFields(value) : temporalPlainDateTimeFields(value);
        return new Backend.PlainDate(fields.isoYear, fields.isoMonth, fields.isoDay).toZonedDateTime("UTC").epochMilliseconds;
      }));
  }
  if (values.some(value => needsCalendarFormatAtTime(state.options, value as number))) {
    // ICU omits related-year fields from resolvedOptions for lunisolar
    // calendars. Retain the original, already-converted component request.
    const options: DateTimeFormatOptions = {...(state.requestedOptions ?? state.options), calendar:state.options.calendar,
      numberingSystem:state.options.numberingSystem,timeZone:state.options.timeZone};
    if (state.options.hourCycle !== undefined) {
      delete options.hour12;
      options.hourCycle = state.options.hourCycle;
    }
    const formatter = createCalendarDateTimeFormat(state.options.locale as string, options);
    return Reflect.apply(formatter[method], formatter, values);
  }
  const result = method === "format" ? Reflect.apply(format, native, [])(values[0]) : Reflect.apply(methods[method], native, values);
  return recoverMissingIsoMonth(result, state.options.locale as string, state.options, method, () => values as number[]);
}
