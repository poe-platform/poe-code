import { Temporal as Backend } from "../../intl-data/dist/temporal-engine.js";
import type { Budget } from "../budget.js";
import { prepareTemporalString } from "../temporal-offset-validation.js";
import { parseTemporalTimeZoneString } from "../temporal-time-zone-string.js";
import { isSandboxTemporalPlainDateTime, temporalPlainDateTimeFields } from "../temporal-plain-date-time.js";
import { createSandboxTemporalPlainDate, hostTemporalPlainDateFields, isSandboxTemporalPlainDate, temporalPlainDateFields } from "../temporal-plain-date.js";
import { createSandboxTemporalZonedDateTime, hostTemporalZonedDateTimeFields, isSandboxTemporalZonedDateTime, temporalZonedDateTimeFields } from "../temporal-zoned-date-time.js";
import { retainValues } from "../resources.js";
import type { SandboxCallContext, SandboxValue } from "../values.js";
import { readTemporalCalendarWithISODefault, validateTemporalEra } from "./temporal-calendar-identifier.js";
import { readTemporalInputField, type TemporalInputState } from "./temporal-input-state.js";

export async function readTemporalRelativeTo(value: SandboxValue, budget: Budget, context?: SandboxCallContext,
  state: TemporalInputState = {phase: "input", index: 0, cursor: 0, normalized: Object.create(null)}): Promise<Backend.PlainDate | Backend.ZonedDateTime | undefined> {
  const normalized = state.normalized;
  const release = retainValues(budget, () => [value, state as unknown as SandboxValue]);
  try {
    if (state.phase === "input") {
      if (value === undefined || isSandboxTemporalZonedDateTime(value) || isSandboxTemporalPlainDate(value)) {
        state.result = value;
        state.phase = "done";
      } else if (isSandboxTemporalPlainDateTime(value)) {
        const fields = temporalPlainDateTimeFields(value);
        state.result = createSandboxTemporalPlainDate(fields);
        state.phase = "done";
      } else if (typeof value === "string") {
        while (state.cursor < value.length) {budget.visitNode(); state.cursor++;}
        state.source = budget.allocateString(prepareTemporalString(value));
        state.phase = "compute";
      } else {
        if (value === null || typeof value !== "object") throw new TypeError("Invalid relativeTo value.");
        state.phase = "calendar";
      }
    }
    if (state.phase === "calendar") {
      const calendarId = await readTemporalCalendarWithISODefault(value, budget, context, state.calendar ??= {phase: "get", cursor: 0});
      const calendar = new Backend.PlainDate(2000, 1, 1, calendarId);
      normalized.calendar = calendar.calendarId;
      state.hasEra = calendar.era !== undefined;
      delete state.calendar;
      state.phase = "fields";
    }
    if (state.phase === "fields") {
      const keys = ["day", ...(state.hasEra ? ["era", "eraYear"] : []), "hour", "microsecond", "millisecond", "minute", "month", "monthCode", "nanosecond", "offset", "second", "timeZone", "year"];
      while (state.index < keys.length) {
        const key = keys[state.index]!;
        const current = await readTemporalInputField(value, key, budget, context, state.field ??= {phase: "get", cursor: 0});
        if (current !== undefined) normalized[key] = current;
        delete state.field;
        state.index++;
      }
      state.phase = "compute";
    }
    if (state.phase === "compute") {
      const input = state.source ?? normalized as Backend.ZonedDateTimeLikeObject & Record<string, string | number>;
      // Validate the complete relative input before the caller reads further guest options.
      // These are normalized primitives, never guest accessors.
      new Backend.Duration().total({relativeTo: input, unit: "nanosecond"});
      validateTemporalEra(normalized.era);
      let relative: Backend.PlainDate | Backend.ZonedDateTime;
      if (typeof input === "string") {
        try {relative = Backend.ZonedDateTime.from(input);}
        catch (error) {
          if (!(error instanceof RangeError)) throw error;
          relative = Backend.PlainDate.from(input);
        }
        if (relative instanceof Backend.ZonedDateTime) parseTemporalTimeZoneString(input);
      } else relative = input.timeZone === undefined ? Backend.PlainDate.from(input) : Backend.ZonedDateTime.from(input);
      state.result = relative instanceof Backend.ZonedDateTime
        ? createSandboxTemporalZonedDateTime(hostTemporalZonedDateTimeFields(relative)!)
        : createSandboxTemporalPlainDate(hostTemporalPlainDateFields(relative)!);
      state.phase = "done";
    }
    if (state.result === undefined) return undefined;
    if (isSandboxTemporalZonedDateTime(state.result)) {
      const fields = temporalZonedDateTimeFields(state.result);
      return new Backend.ZonedDateTime(fields.epochNanoseconds, fields.timeZone, fields.calendar);
    }
    const fields = temporalPlainDateFields(state.result);
    return new Backend.PlainDate(fields.isoYear, fields.isoMonth, fields.isoDay, fields.calendar);
  } finally {release();}
}
