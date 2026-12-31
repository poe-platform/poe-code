import { Temporal as Backend } from "../../intl-data/dist/temporal-engine.js";
import type { Budget } from "../budget.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import { retainValues } from "../resources.js";
import { prepareTemporalString } from "../temporal-offset-validation.js";
import { createSandboxTemporalPlainDateTime, hostTemporalPlainDateTimeFields, isSandboxTemporalPlainDateTime, temporalPlainDateTimeFields, type SandboxTemporalPlainDateTime, type TemporalPlainDateTimeFields } from "../temporal-plain-date-time.js";
import type { SandboxCallContext, SandboxValue } from "../values.js";
import { readTemporalCalendarWithISODefault, validateTemporalEra } from "./temporal-calendar-identifier.js";
import { isSandboxTemporalPlainTime } from "../temporal-plain-time.js";
import { isSandboxTemporalPlainMonthDay } from "../temporal-plain-month-day.js";
import { isSandboxTemporalPlainYearMonth } from "../temporal-plain-year-month.js";
import { isSandboxTemporalPlainDate, temporalPlainDateFields } from "../temporal-plain-date.js";
import { isSandboxTemporalZonedDateTime, temporalZonedDateTimeFields } from "../temporal-zoned-date-time.js";
import { readTemporalInputField, readTemporalInputOption, type TemporalInputState } from "./temporal-input-state.js";

export async function readTemporalPlainDateTime(input: SandboxValue, options: SandboxValue, budget: Budget, context?: SandboxCallContext, baseFields?: TemporalPlainDateTimeFields, progress?: TemporalInputState<TemporalPlainDateTimeFields>): Promise<SandboxTemporalPlainDateTime> {
  const frame = context?.reflectionFrame;
  const saved = frame?.operation === "Temporal.PlainDateTime.from" || frame?.operation === "Temporal.PlainDateTime.with" || frame?.operation === "Temporal.PlainDateTime.equals" ? frame : undefined;
  const state = (progress ?? saved?.state ?? {phase: "init", index: 0, cursor: 0, normalized: Object.create(null)}) as TemporalInputState<TemporalPlainDateTimeFields>;
  if (saved !== undefined && progress === undefined) saved.state = state as unknown as SandboxValue;
  const normalized = state.normalized;
  const release = retainValues(budget, () => [input, options, state, baseFields]);
  try {
    input = state.source ?? input;
    if (state.phase === "init") {
      if (baseFields !== undefined) {
        if (isSandboxTemporalPlainYearMonth(input) || isSandboxTemporalPlainMonthDay(input) || input === null || typeof input !== "object" || isSandboxTemporalPlainDateTime(input) || isSandboxTemporalPlainTime(input) || isSandboxTemporalPlainDate(input) || isSandboxTemporalZonedDateTime(input))
          throw new TypeError("PlainDateTime with requires a partial date-time object.");
        // Instant and Duration are valid partial objects if they carry relevant fields.
      }
      state.phase = baseFields === undefined ? "input" : "partial";
    }
    if (state.phase === "partial") {
      const keys = ["calendar", "timeZone"];
      while (state.index < keys.length) {
        const field = state.field ??= {phase: "get", cursor: 0};
        const current = await sandboxGetProperty(input, keys[state.index]!, input, budget, context, undefined, field.property ??= {phase: "init"});
        if (current !== undefined) throw new TypeError("Partial Temporal objects cannot specify calendar or timeZone.");
        delete state.field;
        state.index++;
      }
      state.index = 0;
      state.phase = "input";
    }
    if (state.phase === "input") {
      if (isSandboxTemporalPlainDateTime(input)) state.fields = temporalPlainDateTimeFields(input);
      else if (isSandboxTemporalZonedDateTime(input)) {
        const zoned = temporalZonedDateTimeFields(input);
        state.fields = hostTemporalPlainDateTimeFields(new Backend.ZonedDateTime(zoned.epochNanoseconds, zoned.timeZone, zoned.calendar).toPlainDateTime())!;
      }
      else if (isSandboxTemporalPlainDate(input)) state.fields = {
        ...temporalPlainDateFields(input), hour: 0, minute: 0, second: 0,
        millisecond: 0, microsecond: 0, nanosecond: 0
      };
      else if (typeof input === "string") {
        while (state.cursor < input.length) { budget.visitNode(); state.cursor++; }
        input = state.source = budget.allocateString(prepareTemporalString(input));
        let source = input;
        let originalYear: number | undefined;
        const digits = input.slice(1, 7);
        if ((input[0] === "+" || input[0] === "-") && digits.length === 6 &&
            [...digits].every(char => char >= "0" && char <= "9") && input.slice(0, 7) !== "-000000") {
          originalYear = Number(input.slice(0, 7));
          // ISO leap-day validity repeats every 400 years. Parse expanded years
          // in an equivalent in-range cycle, then restore the original ISO year.
          // This separates grammar/calendar errors from the range check that must
          // follow guest option reads. Calendar annotations do not change ISO input.
          const representative = 2000 + ((originalYear % 400) + 400) % 400;
          source = budget.allocateString(`+${String(representative).padStart(6, "0")}${input.slice(7)}`);
        }
        const parsed = hostTemporalPlainDateTimeFields(Backend.PlainDateTime.from(source))!;
        state.fields = originalYear === undefined ? parsed : { ...parsed, isoYear: originalYear };
      }
      else {
        if (input === null || typeof input !== "object") throw new TypeError("PlainDateTime input must be a string or object.");
        state.phase = "calendar";
      }
      if (state.phase === "input") state.phase = "options";
    }
    if (state.phase === "calendar") {
      const calendar = baseFields?.calendar ?? await readTemporalCalendarWithISODefault(input, budget, context,
        state.calendar ??= {phase: "get", cursor: 0});
      if (baseFields === undefined) normalized.calendar = calendar;
      state.hasEra = new Backend.PlainDate(2000, 1, 1, calendar).era !== undefined;
      delete state.calendar;
      state.phase = "fields";
    }
    if (state.phase === "fields") {
      const keys = ["day", ...(state.hasEra ? ["era", "eraYear"] : []), "hour", "microsecond", "millisecond", "minute", "month", "monthCode", "nanosecond", "second", "year"];
      while (state.index < keys.length) {
        const key = keys[state.index]!;
        const current = await readTemporalInputField(input, key, budget, context, state.field ??= {phase: "get", cursor: 0});
        if (current !== undefined) normalized[key] = current;
        delete state.field;
        state.index++;
      }
      if (baseFields !== undefined && Object.keys(normalized).length === 0)
        throw new TypeError("Partial Temporal input requires at least one field.");
      state.index = 0;
      state.phase = "options";
    }
    if (state.phase === "options") {
      if (options !== undefined && (options === null || typeof options !== "object")) throw new TypeError("Temporal options must be an object.");
      state.settings ??= Object.create(null);
      const overflow = await readTemporalInputOption(options, "overflow", budget, context, state.field ??= {phase: "get", cursor: 0}) ?? "constrain";
      if (overflow !== "constrain" && overflow !== "reject") throw new RangeError("Invalid Temporal overflow option.");
      state.settings!.overflow = overflow;
      delete state.field;
      state.phase = "compute";
    }
    if (state.phase === "compute") {
      if (state.fields === undefined) {
        const result = baseFields === undefined
          ? Backend.PlainDateTime.from(normalized as Backend.DateTimeLikeObject & Record<string, string | number>, { overflow: state.settings!.overflow as "constrain" | "reject" })
          : new Backend.PlainDateTime(baseFields.isoYear, baseFields.isoMonth, baseFields.isoDay,
            baseFields.hour, baseFields.minute, baseFields.second, baseFields.millisecond, baseFields.microsecond,
            baseFields.nanosecond, baseFields.calendar).with(normalized, { overflow: state.settings!.overflow as "constrain" | "reject" });
        validateTemporalEra(normalized.era);
        state.fields = hostTemporalPlainDateTimeFields(result)!;
      }
      state.result = createSandboxTemporalPlainDateTime(state.fields!);
      state.phase = "done";
    }
    return state.result as ReturnType<typeof createSandboxTemporalPlainDateTime>;
  } finally { release(); }
}
