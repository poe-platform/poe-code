import { Temporal as Backend } from "../../intl-data/dist/temporal-engine.js";
import type { Budget } from "../budget.js";
import { retainValues } from "../resources.js";
import { temporalDurationFieldNames } from "../temporal-duration.js";
import { createSandboxTemporalPlainDateTime, hostTemporalPlainDateTimeFields, type SandboxTemporalPlainDateTime, type TemporalPlainDateTimeFields } from "../temporal-plain-date-time.js";
import type { SandboxCallContext, SandboxValue } from "../values.js";
import { readTemporalDuration, type TemporalDurationInputState } from "./temporal-duration-input.js";
import { readTemporalInputOption, type TemporalFieldState } from "./temporal-input-state.js";

export async function addTemporalPlainDateTime(fields: TemporalPlainDateTimeFields, input: SandboxValue, options: SandboxValue,
  operation: "add" | "subtract", budget: Budget, context?: SandboxCallContext) {
  const frame = context?.reflectionFrame;
  const state = (frame?.state ?? {phase: "duration", input: {phase: "input", index: 0, cursor: 0, fields: Object.create(null)}}) as {
    phase: "duration" | "options" | "install"; input: TemporalDurationInputState;
    duration?: Record<string, number>; field?: TemporalFieldState; result?: SandboxTemporalPlainDateTime;
  };
  if (frame !== undefined) frame.state = state as unknown as SandboxValue;
  const release = retainValues(budget, () => [fields, input, options, state]);
  try {
    if (state.phase === "duration") {
      const duration = await readTemporalDuration(input, budget, context, state.input);
      state.duration = Object.fromEntries(temporalDurationFieldNames.map(name => [name, duration[name]]));
      state.phase = "options";
    }
    if (state.phase === "options") {
      if (options !== undefined && (options === null || typeof options !== "object"))
        throw new TypeError("PlainDateTime arithmetic options must be an object.");
      const overflow = await readTemporalInputOption(options, "overflow", budget, context, state.field ??= {phase: "get", cursor: 0}) ?? "constrain";
      if (overflow !== "constrain" && overflow !== "reject") throw new RangeError("Invalid Temporal overflow option.");
      const value = new Backend.PlainDateTime(fields.isoYear, fields.isoMonth, fields.isoDay,
        fields.hour, fields.minute, fields.second, fields.millisecond, fields.microsecond, fields.nanosecond, fields.calendar);
      const result = value[operation](state.duration!, { overflow });
      state.result = createSandboxTemporalPlainDateTime(hostTemporalPlainDateTimeFields(result)!);
      delete state.field;
      state.phase = "install";
    }
    return state.result!;
  } finally { release(); }
}
