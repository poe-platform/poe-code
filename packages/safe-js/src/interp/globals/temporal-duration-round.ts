import { Temporal as Backend } from "../../intl-data/dist/temporal-engine.js";
import type { Budget } from "../budget.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import { retainValues } from "../resources.js";
import { createSandboxTemporalDuration, temporalDurationFieldNames, type SandboxTemporalDuration, type TemporalDurationFields } from "../temporal-duration.js";
import type { SandboxCallContext, SandboxValue } from "../values.js";
import { readTemporalRelativeTo } from "./temporal-relative-to.js";
import { readTemporalInputField, readTemporalInputOption, type TemporalFieldState, type TemporalInputState } from "./temporal-input-state.js";

export async function roundTemporalDuration(fields: TemporalDurationFields, options: SandboxValue, budget: Budget, context?: SandboxCallContext) {
  if (typeof options !== "string" && (options === null || typeof options !== "object"))
    throw new TypeError("Duration round requires a unit string or options object.");
  const initial = {phase: "options", index: 0, normalized: Object.create(null)};
  const frame = context?.reflectionFrame;
  const state = (frame === undefined ? initial : frame.state ??= initial) as {
    phase: string; index: number; normalized: Omit<Backend.DurationRoundingOptions, "relativeTo">;
    field?: TemporalFieldState; input?: TemporalInputState; result?: SandboxTemporalDuration;
  };
  const normalized = state.normalized;
  const release = retainValues(budget, () => [fields, options, state as unknown as SandboxValue]);
  try {
    const keys = ["largestUnit", "relativeTo", "roundingIncrement", "roundingMode", "smallestUnit"] as const;
    while (state.index < keys.length) {
      const key = keys[state.index];
      if (typeof options === "string" && key !== "smallestUnit") {state.index++; continue;}
      const field = state.field ??= {phase: "get", cursor: 0};
      if (key === "relativeTo") {
        if (field.phase === "get") {
          field.current = await sandboxGetProperty(options, key, options, budget, context, undefined, field.property ??= {phase: "init"});
          delete field.property;
          field.phase = "done";
        }
        await readTemporalRelativeTo(field.current, budget, context, state.input ??= {phase: "input", index: 0, cursor: 0, normalized: Object.create(null)});
      } else if (key === "roundingIncrement") {
        const number = await readTemporalInputField(options, key, budget, context, field) as number | undefined;
        if (number !== undefined) {
          if (number < 1 || number > 1000000000) throw new RangeError("Invalid Temporal rounding increment.");
          normalized.roundingIncrement = number;
        }
      } else {
        if (typeof options === "string" && field.phase === "get") {field.current = options; field.phase = "convert";}
        const text = await readTemporalInputOption(options, key, budget, context, field);
        if (text !== undefined) {
          if (key === "roundingMode") {
            const mode = (["ceil", "floor", "expand", "trunc", "halfCeil", "halfFloor", "halfExpand", "halfTrunc", "halfEven"] as const).find(mode => mode === text);
            if (mode === undefined) throw new RangeError("Invalid Temporal rounding mode.");
            normalized.roundingMode = mode;
          } else if (key === "largestUnit" && text === "auto") normalized.largestUnit = "auto";
          else {
            const unit = (["year", "month", "week", "day", "hour", "minute", "second", "millisecond", "microsecond", "nanosecond"] as const).find(unit => text === unit || text === `${unit}s`);
            if (unit === undefined) throw new RangeError("Invalid Temporal rounding unit.");
            normalized[key] = unit;
          }
        }
      }
      delete state.field;
      state.index++;
    }
    if (state.phase === "options") {
      const relativeTo = await readTemporalRelativeTo(state.input?.result, budget);
      const result = Backend.Duration.from(fields).round({...normalized, relativeTo});
      state.result = createSandboxTemporalDuration(Object.fromEntries(temporalDurationFieldNames.map(name => [name, result[name]])));
      state.phase = "done";
    }
    return state.result!;
  } finally { release(); }
}
