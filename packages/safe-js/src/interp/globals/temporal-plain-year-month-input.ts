import { Temporal as Backend } from "../../intl-data/dist/temporal-engine.js";
import type { Budget } from "../budget.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import { retainValues } from "../resources.js";
import { prepareTemporalString } from "../temporal-offset-validation.js";
import { createSandboxTemporalPlainYearMonth, hostTemporalPlainYearMonthFields, isSandboxTemporalPlainYearMonth, temporalPlainYearMonthFields, type TemporalPlainYearMonthFields } from "../temporal-plain-year-month.js";
import { isSandboxTemporalPlainMonthDay } from "../temporal-plain-month-day.js";
import { isSandboxTemporalPlainDate } from "../temporal-plain-date.js";
import { isSandboxTemporalPlainDateTime } from "../temporal-plain-date-time.js";
import { isSandboxTemporalPlainTime } from "../temporal-plain-time.js";
import { isSandboxTemporalZonedDateTime } from "../temporal-zoned-date-time.js";
import type { SandboxCallContext, SandboxValue } from "../values.js";
import { readTemporalCalendarWithISODefault, validateTemporalEra } from "./temporal-calendar-identifier.js";
import { readTemporalInputField, readTemporalInputOption, type TemporalInputState } from "./temporal-input-state.js";

export async function readTemporalPlainYearMonth(input: SandboxValue, options: SandboxValue, budget: Budget, context?: SandboxCallContext, baseFields?: TemporalPlainYearMonthFields, progress?: TemporalInputState<TemporalPlainYearMonthFields>) {
  const frame = context?.reflectionFrame;
  const saved = frame?.operation === "Temporal.PlainYearMonth.from" || frame?.operation === "Temporal.PlainYearMonth.with" || frame?.operation === "Temporal.PlainYearMonth.equals" ? frame : undefined;
  const state = (progress ?? saved?.state ?? {phase: "init", index: 0, cursor: 0, normalized: Object.create(null)}) as TemporalInputState<TemporalPlainYearMonthFields>;
  if (saved !== undefined && progress === undefined) saved.state = state as unknown as SandboxValue;
  const normalized = state.normalized;
  const release = retainValues(budget, () => [input, options, state, baseFields]);
  try {
    input = state.source ?? input;
    if (state.phase === "init") {
      if (baseFields !== undefined) {
        if (input === null || typeof input !== "object" || isSandboxTemporalPlainYearMonth(input) || isSandboxTemporalPlainMonthDay(input) || isSandboxTemporalPlainDate(input) || isSandboxTemporalPlainDateTime(input) || isSandboxTemporalPlainTime(input) || isSandboxTemporalZonedDateTime(input))
          throw new TypeError("PlainYearMonth with requires a partial date object.");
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
      if (isSandboxTemporalPlainYearMonth(input)) state.fields = temporalPlainYearMonthFields(input);
      else if (typeof input === "string") {
        while (state.cursor < input.length) { budget.visitNode(); state.cursor++; }
        input = state.source = budget.allocateString(prepareTemporalString(input));
        let parsedSource = input;
        const digits = input.slice(1, 7);
        if ((input[0] === "+" || input[0] === "-") && digits.length === 6 &&
            [...digits].every(char => char >= "0" && char <= "9") && input.slice(0, 7) !== "-000000") {
          const year = Number(input.slice(0, 7));
          const representative = 2000 + ((year % 400) + 400) % 400;
          // Validate grammar/calendar before guest options, but defer actual
          // representable-range checks until after those options.
          parsedSource = budget.allocateString(`+${String(representative).padStart(6, "0")}${input.slice(7)}`);
        }
        Backend.PlainYearMonth.from(parsedSource);
      }
      else {
        if (input === null || typeof input !== "object") throw new TypeError("PlainYearMonth input must be a string or object.");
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
      const keys = [...(state.hasEra ? ["era", "eraYear"] : []), "month", "monthCode", "year"];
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
        const value = baseFields === undefined
          ? Backend.PlainYearMonth.from(typeof input === "string" ? input : normalized as Backend.DateLikeObject & Record<string, string | number>, { overflow: state.settings!.overflow as "constrain" | "reject" })
          : new Backend.PlainYearMonth(baseFields.isoYear, baseFields.isoMonth, baseFields.calendar, baseFields.isoDay).with(normalized, { overflow: state.settings!.overflow as "constrain" | "reject" });
        validateTemporalEra(normalized.era);
        state.fields = hostTemporalPlainYearMonthFields(value)!;
      }
      state.result = createSandboxTemporalPlainYearMonth(state.fields!);
      state.phase = "done";
    }
    return state.result as ReturnType<typeof createSandboxTemporalPlainYearMonth>;
  } finally { release(); }
}
