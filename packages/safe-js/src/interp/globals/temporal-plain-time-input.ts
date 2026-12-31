import { Temporal as Backend } from "../../intl-data/dist/temporal-engine.js";
import type { Budget } from "../budget.js";
import { prepareTemporalString } from "../temporal-offset-validation.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import { retainValues } from "../resources.js";
import { isSandboxTemporalPlainTime, temporalPlainTimeFieldNames, temporalPlainTimeFields, type TemporalPlainTimeFields } from "../temporal-plain-time.js";
import { isSandboxTemporalPlainMonthDay } from "../temporal-plain-month-day.js";
import { isSandboxTemporalPlainYearMonth } from "../temporal-plain-year-month.js";
import { isSandboxTemporalPlainDateTime, temporalPlainDateTimeFields } from "../temporal-plain-date-time.js";
import { isSandboxTemporalPlainDate } from "../temporal-plain-date.js";
import { isSandboxTemporalZonedDateTime, temporalZonedDateTimeFields } from "../temporal-zoned-date-time.js";
import type { SandboxCallContext, SandboxValue } from "../values.js";
import {readTemporalInputField, readTemporalInputOption, type TemporalInputState} from "./temporal-input-state.js";

export async function readTemporalPlainTime(input: SandboxValue, options: SandboxValue, budget: Budget, context?: SandboxCallContext, baseFields?: TemporalPlainTimeFields, progress?: TemporalInputState<TemporalPlainTimeFields>): Promise<TemporalPlainTimeFields> {
  const frame = context?.reflectionFrame;
  const saved = frame?.operation === "Temporal.PlainTime.from" || frame?.operation === "Temporal.PlainTime.with" || frame?.operation === "Temporal.PlainTime.equals" ? frame : undefined;
  const state = (progress ?? saved?.state ?? {phase: "init", index: 0, cursor: 0, normalized: Object.create(null)}) as TemporalInputState<TemporalPlainTimeFields>;
  if (saved !== undefined && progress === undefined) saved.state = state as unknown as SandboxValue;
  const release = retainValues(budget, () => [input, options, state, baseFields]);
  try {
    if (state.phase === "init") {
      if (baseFields !== undefined && (isSandboxTemporalPlainYearMonth(input) || isSandboxTemporalPlainMonthDay(input) || input === null || typeof input !== "object" || isSandboxTemporalPlainTime(input) || isSandboxTemporalPlainDateTime(input) || isSandboxTemporalPlainDate(input) || isSandboxTemporalZonedDateTime(input)))
          throw new TypeError("PlainTime with requires a partial time object.");
      // Instant and Duration are deliberately not excluded by this operation.
      state.phase = baseFields === undefined ? "input" : "partial";
    }
    if (state.phase === "partial") {
      const keys = ["calendar", "timeZone"];
      while (state.index < keys.length) {
        const field = state.field ??= {phase: "get", cursor: 0};
        const current = await sandboxGetProperty(input, keys[state.index]!, input, budget, context, undefined, field.property ??= {phase: "init"});
        if (current !== undefined) throw new TypeError("Partial time objects cannot specify calendar or timeZone.");
        delete state.field;
        state.index++;
      }
      state.index = 0;
      state.phase = "input";
    }
    if (state.phase === "input") {
      let parsed: Backend.PlainTime | undefined;
      if (isSandboxTemporalPlainTime(input)) state.fields = temporalPlainTimeFields(input);
      else if (isSandboxTemporalZonedDateTime(input)) {
        const zoned = temporalZonedDateTimeFields(input);
        parsed = new Backend.ZonedDateTime(zoned.epochNanoseconds, zoned.timeZone, zoned.calendar).toPlainTime();
      } else if (isSandboxTemporalPlainDateTime(input)) {
        const dateTime = temporalPlainDateTimeFields(input);
        state.fields = Object.fromEntries(temporalPlainTimeFieldNames.map(name => [name, dateTime[name]])) as TemporalPlainTimeFields;
      } else if (typeof input === "string") {
        budget.allocateString(input);
        while (state.cursor < input.length) {budget.visitNode(); state.cursor++;}
        state.source = budget.allocateString(prepareTemporalString(input, true));
        parsed = Backend.PlainTime.from(state.source);
      } else {
        if (input === null || typeof input !== "object") throw new TypeError("PlainTime input must be a string or object.");
        state.phase = "fields";
      }
      if (parsed !== undefined) state.fields = Object.fromEntries(temporalPlainTimeFieldNames.map(name => [name, parsed[name]])) as TemporalPlainTimeFields;
      if (state.phase === "input") state.phase = "options";
    }
    if (state.phase === "fields") {
      const keys = ["hour", "microsecond", "millisecond", "minute", "nanosecond", "second"];
      while (state.index < keys.length) {
        const key = keys[state.index]!;
        const current = await readTemporalInputField(input, key, budget, context, state.field ??= {phase: "get", cursor: 0});
        if (current !== undefined) state.normalized[key] = current;
        delete state.field;
        state.index++;
      }
      if (Object.keys(state.normalized).length === 0) throw new TypeError("PlainTime input requires at least one time field.");
      state.index = 0;
      state.phase = "options";
    }
    if (state.phase === "options") {
      if (options !== undefined && (options === null || typeof options !== "object")) throw new TypeError("PlainTime options must be an object.");
      state.settings ??= Object.create(null);
      const overflow = await readTemporalInputOption(options, "overflow", budget, context, state.field ??= {phase: "get", cursor: 0}) ?? "constrain";
      if (overflow !== "constrain" && overflow !== "reject") throw new RangeError("Invalid Temporal overflow option.");
      state.settings!.overflow = overflow;
      delete state.field;
      state.phase = "compute";
    }
    if (state.phase === "compute") {
      if (state.fields === undefined) {
        const fields = state.normalized as Record<string, number>;
        const result = Backend.PlainTime.from(baseFields === undefined ? fields : {...baseFields, ...fields}, {overflow: state.settings!.overflow as "constrain" | "reject"});
        state.fields = Object.fromEntries(temporalPlainTimeFieldNames.map(name => [name, result[name]])) as TemporalPlainTimeFields;
      }
      state.phase = "done";
    }
    return state.fields!;
  } finally { release(); }
}
