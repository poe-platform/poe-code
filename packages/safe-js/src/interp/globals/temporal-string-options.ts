import type { Budget } from "../budget.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import { retainValues } from "../resources.js";
import type { SandboxCallContext, SandboxValue } from "../values.js";
import {readTemporalInputOption, type TemporalFieldState} from "./temporal-input-state.js";

export type TemporalStringOptionsState = {
  index: number;
  normalized: Record<string, string | number>;
  field?: TemporalFieldState;
};

export async function readTemporalStringOptions(options: SandboxValue, budget: Budget, context?: SandboxCallContext, includeCalendar = false, includeZone = false,
  state: TemporalStringOptionsState = {index: 0, normalized: Object.create(null)}): Promise<Record<string, string | number>> {
  if (options !== undefined && (options === null || typeof options !== "object"))
    throw new TypeError("Temporal formatting options must be an object.");
  const normalized = state.normalized;
  const release = retainValues(budget, () => [options, state]);
  try {
    const keys = [...(includeCalendar ? ["calendarName"] : []), "fractionalSecondDigits", ...(includeZone ? ["offset"] : []),
      "roundingMode", "smallestUnit", ...(includeZone ? ["timeZoneName"] : [])];
    while (state.index < keys.length) {
      const key = keys[state.index]!, field = state.field ??= {phase: "get", cursor: 0};
      if (key === "fractionalSecondDigits" && field.phase === "get") {
        field.current = options === undefined ? undefined : await sandboxGetProperty(options, key, options, budget, context, undefined, field.property ??= {phase: "init"});
        delete field.property; field.phase = field.current === undefined ? "done" : "convert";
      }
      if (key === "fractionalSecondDigits" && field.phase === "convert" && typeof field.current === "number") {
        const digits = Math.floor(field.current);
        if (!Number.isFinite(digits) || digits < 0 || digits > 9) throw new RangeError("Invalid fractional second digits.");
        normalized[key] = digits === 0 ? 0 : digits;
      } else {
        const text = await readTemporalInputOption(options, key, budget, context, field);
        if (text !== undefined) {
          if (key === "calendarName") {
            if (!["auto", "always", "never", "critical"].includes(text)) throw new RangeError("Invalid calendar display option.");
          } else if (key === "fractionalSecondDigits") {
            if (text !== "auto") throw new RangeError("Invalid fractional second digits.");
          } else if (key === "offset") {
            if (!["auto", "never"].includes(text)) throw new RangeError("Invalid offset display option.");
          } else if (key === "roundingMode") {
            if (!["ceil", "floor", "expand", "trunc", "halfCeil", "halfFloor", "halfExpand", "halfTrunc", "halfEven"].includes(text))
              throw new RangeError("Invalid Temporal rounding mode.");
          } else if (key === "smallestUnit") {
            const unit = text.endsWith("s") ? text.slice(0, -1) : text;
            if (!(includeZone && text === "auto") && !(includeZone ? ["year", "month", "week", "day", "hour", "minute", "second", "millisecond", "microsecond", "nanosecond"] : ["minute", "second", "millisecond", "microsecond", "nanosecond"]).includes(unit))
              throw new RangeError("Invalid Temporal formatting unit.");
            normalized[key] = unit;
          } else if (!["auto", "never", "critical"].includes(text)) throw new RangeError("Invalid time zone display option.");
          if (key !== "smallestUnit") normalized[key] = text;
        }
      }
      delete state.field; state.index++;
    }
    if (includeZone && normalized.smallestUnit !== undefined && !["minute", "second", "millisecond", "microsecond", "nanosecond"].includes(String(normalized.smallestUnit)))
      throw new RangeError("Invalid Temporal formatting unit.");
    return normalized;
  } finally { release(); }
}
