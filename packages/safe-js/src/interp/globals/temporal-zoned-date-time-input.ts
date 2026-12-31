import { Temporal as Backend } from "../../intl-data/dist/temporal-engine.js";
import type { Budget } from "../budget.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import { retainValues } from "../resources.js";
import { prepareTemporalString } from "../temporal-offset-validation.js";
import { parseTemporalTimeZoneString } from "../temporal-time-zone-string.js";
import { createSandboxTemporalZonedDateTime, hostTemporalZonedDateTimeFields, isSandboxTemporalZonedDateTime, temporalZonedDateTimeFields, type TemporalZonedDateTimeFields } from "../temporal-zoned-date-time.js";
import type { SandboxCallContext, SandboxValue } from "../values.js";
import { readTemporalCalendarWithISODefault, validateTemporalEra } from "./temporal-calendar-identifier.js";
import { isSandboxTemporalPlainDate } from "../temporal-plain-date.js";
import { isSandboxTemporalPlainDateTime } from "../temporal-plain-date-time.js";
import { isSandboxTemporalPlainTime } from "../temporal-plain-time.js";
import { isSandboxTemporalPlainMonthDay } from "../temporal-plain-month-day.js";
import { isSandboxTemporalPlainYearMonth } from "../temporal-plain-year-month.js";
import { readTemporalInputField, readTemporalInputOption, type TemporalInputState } from "./temporal-input-state.js";

export async function readTemporalZonedDateTime(input: SandboxValue, options: SandboxValue, budget: Budget, context?: SandboxCallContext, baseFields?: TemporalZonedDateTimeFields, progress?: TemporalInputState<TemporalZonedDateTimeFields>) {
  const frame = context?.reflectionFrame;
  const saved = frame?.operation === "Temporal.ZonedDateTime.from" || frame?.operation === "Temporal.ZonedDateTime.with" || frame?.operation === "Temporal.ZonedDateTime.equals" ? frame : undefined;
  const state = (progress ?? saved?.state ?? {phase: "init", index: 0, cursor: 0, normalized: Object.create(null)}) as TemporalInputState<TemporalZonedDateTimeFields>;
  if (saved !== undefined && progress === undefined) saved.state = state as unknown as SandboxValue;
  const normalized = state.normalized;
  const release = retainValues(budget, () => [input, options, state, baseFields]);
  try {
    input = state.source ?? input;
    if (state.phase === "init") {
      if (baseFields !== undefined) {
        if (isSandboxTemporalPlainYearMonth(input) || isSandboxTemporalPlainMonthDay(input) || input === null || typeof input !== "object" || isSandboxTemporalZonedDateTime(input) ||
            isSandboxTemporalPlainDate(input) || isSandboxTemporalPlainDateTime(input) || isSandboxTemporalPlainTime(input))
          throw new TypeError("ZonedDateTime with requires a partial object.");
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
      if (isSandboxTemporalZonedDateTime(input)) state.fields = temporalZonedDateTimeFields(input);
      else if (typeof input === "string") {
        while (state.cursor < input.length) { budget.visitNode(); state.cursor++; }
        input = state.source = budget.allocateString(prepareTemporalString(input));
        let source = input;
        const signed = input[0] === "+" || input[0] === "-";
        const width = signed ? 7 : 4;
        const digits = input.slice(signed ? 1 : 0, width);
        if (digits.length === (signed ? 6 : 4) && [...digits].every(char => char >= "0" && char <= "9") && input.slice(0, 7) !== "-000000") {
          const year = Number(input.slice(0, width));
          const representative = 2000 + ((year % 400) + 400) % 400;
          source = budget.allocateString(`${String(representative)}${input.slice(width)}`);
        }
        // Validate grammar/identifiers first, without rejecting a representable
        // grammar date for epoch limits or an offset policy chosen by options.
        parseTemporalTimeZoneString(source);
        Backend.ZonedDateTime.from(source, { offset: "ignore", disambiguation: "compatible" });
      }
      else {
        if (input === null || typeof input !== "object") throw new TypeError("ZonedDateTime input must be a string or object.");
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
      const keys = ["day", ...(state.hasEra ? ["era", "eraYear"] : []), "hour", "microsecond", "millisecond", "minute", "month", "monthCode", "nanosecond", "offset", "second", ...(baseFields === undefined ? ["timeZone"] : []), "year"];
      while (state.index < keys.length) {
        const key = keys[state.index]!;
        const current = await readTemporalInputField(input, key, budget, context, state.field ??= {phase: "get", cursor: 0});
        if (key === "timeZone" && current === undefined) throw new TypeError("ZonedDateTime requires timeZone.");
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
      const keys = [
        ["disambiguation", "compatible", ["compatible", "earlier", "later", "reject"]],
        ["offset", baseFields === undefined ? "reject" : "prefer", ["prefer", "use", "ignore", "reject"]],
        ["overflow", "constrain", ["constrain", "reject"]]
      ] as const;
      while (state.index < keys.length) {
        const [key, fallback, allowed] = keys[state.index]!;
        const value = await readTemporalInputOption(options, key, budget, context, state.field ??= {phase: "get", cursor: 0}) ?? fallback;
        if (!(allowed as readonly string[]).includes(value)) throw new RangeError(`Invalid Temporal ${key}.`);
        state.settings![key] = value;
        delete state.field;
        state.index++;
      }
      state.phase = "compute";
    }
    if (state.phase === "compute") {
      if (state.fields === undefined) {
        // Missing date fields stay missing for backend validation after options.
        const result = baseFields === undefined
          ? Backend.ZonedDateTime.from(typeof input === "string" ? input : normalized as Backend.ZonedDateTimeLikeObject & Record<string, string | number>, state.settings)
          : new Backend.ZonedDateTime(baseFields.epochNanoseconds, baseFields.timeZone, baseFields.calendar).with(normalized, state.settings);
        validateTemporalEra(normalized.era);
        state.fields = hostTemporalZonedDateTimeFields(result)!;
      }
      state.result = createSandboxTemporalZonedDateTime(state.fields!);
      state.phase = "done";
    }
    return state.result as ReturnType<typeof createSandboxTemporalZonedDateTime>;
  } finally { release(); }
}
