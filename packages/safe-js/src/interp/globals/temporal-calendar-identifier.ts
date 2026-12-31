import { Temporal as Backend } from "../../intl-data/dist/temporal-engine.js";
import type { Budget } from "../budget.js";
import { isSandboxTemporalPlainDateTime, temporalPlainDateTimeFields } from "../temporal-plain-date-time.js";
import { isSandboxTemporalPlainDate, temporalPlainDateFields } from "../temporal-plain-date.js";
import { isSandboxTemporalPlainMonthDay, temporalPlainMonthDayFields } from "../temporal-plain-month-day.js";
import { isSandboxTemporalPlainYearMonth, temporalPlainYearMonthFields } from "../temporal-plain-year-month.js";
import { isSandboxTemporalZonedDateTime, temporalZonedDateTimeFields } from "../temporal-zoned-date-time.js";
import { parseTemporalCalendarString } from "../temporal-time-zone-string.js";
import type { SandboxCallContext, SandboxValue } from "../values.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import { retainValues } from "../resources.js";
import type { PropertyOperationState } from "../property-operation-state.js";

export type TemporalCalendarState = {
  phase: "get" | "identifier";
  cursor: number;
  current?: SandboxValue;
  property?: PropertyOperationState;
};

// CanonicalizeEraInCalendar matches these names and aliases exactly. The
// backend also accepts case folding, punctuation, accents, and "a"/"b".
const calendarEras = new Set(["be", "am", "aa", "ce", "ad", "bce", "bc", "shaka", "ah", "bh",
  "reiwa", "heisei", "showa", "taisho", "meiji", "ap", "roc", "broc"]);

export function validateTemporalEra(era: string | number | undefined): void {
  if (era !== undefined && (typeof era !== "string" || !calendarEras.has(era)))
    throw new RangeError("Invalid calendar era.");
}

export async function readTemporalCalendarWithISODefault(value: SandboxValue, budget: Budget, context?: SandboxCallContext,
  state: TemporalCalendarState = {phase: "get", cursor: 0}): Promise<string> {
  if (isSandboxTemporalPlainDate(value) || isSandboxTemporalPlainDateTime(value) ||
      isSandboxTemporalPlainMonthDay(value) || isSandboxTemporalPlainYearMonth(value) ||
      isSandboxTemporalZonedDateTime(value)) return readTemporalCalendarIdentifier(value, budget);
  const release = retainValues(budget, () => [value, state]);
  try {
    if (state.phase === "get") {
      state.current = await sandboxGetProperty(value, "calendar", value, budget, context, undefined, state.property ??= {phase: "init"});
      delete state.property;
      state.phase = "identifier";
    }
    return state.current === undefined ? "iso8601" : readTemporalCalendarIdentifier(state.current, budget, state);
  } finally { release(); }
}

export function readTemporalCalendarIdentifier(value: SandboxValue, budget: Budget, progress?: {cursor: number}): string {
  if (isSandboxTemporalPlainYearMonth(value)) return temporalPlainYearMonthFields(value).calendar;
  if (isSandboxTemporalPlainMonthDay(value)) return temporalPlainMonthDayFields(value).calendar;
  if (isSandboxTemporalZonedDateTime(value)) return temporalZonedDateTimeFields(value).calendar;
  if (isSandboxTemporalPlainDateTime(value)) return temporalPlainDateTimeFields(value).calendar;
  if (isSandboxTemporalPlainDate(value)) return temporalPlainDateFields(value).calendar;
  if (typeof value !== "string") throw new TypeError("Calendar must be a string or calendar-bearing Temporal value.");
  if (progress === undefined) budget.visitNode(value.length);
  else while (progress.cursor < value.length) { budget.visitNode(); progress.cursor++; }
  const identifier = parseTemporalCalendarString(value);
  return budget.allocateString(new Backend.PlainDate(2000, 1, 1, identifier).calendarId);
}
