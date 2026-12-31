import { Temporal as Backend } from "../../intl-data/dist/temporal-engine.js";
import type { Budget } from "../budget.js";
import { retainValues } from "../resources.js";
import { createSandboxTemporalPlainTime, temporalPlainTimeFieldNames, type TemporalPlainTimeFields } from "../temporal-plain-time.js";
import type { SandboxCallContext, SandboxValue } from "../values.js";
import { readTemporalRoundingOptions, type TemporalRoundingState } from "./temporal-rounding-options.js";

export type PlainTimeRoundState = TemporalRoundingState<Backend.TimeUnit> & {
  phase: "options" | "install";
  result?: SandboxValue;
  lookup?: {value?: SandboxValue; depth?: number};
};

export async function roundTemporalPlainTime(fields: TemporalPlainTimeFields, options: SandboxValue, budget: Budget, context: SandboxCallContext | undefined, state: PlainTimeRoundState) {
  const release = retainValues(budget, () => [fields, options]);
  try {
    const normalized = await readTemporalRoundingOptions(options,
      ["hour", "minute", "second", "millisecond", "microsecond", "nanosecond"], budget, context, state);
    const result = Backend.PlainTime.from(fields).round(normalized);
    return createSandboxTemporalPlainTime(Object.fromEntries(temporalPlainTimeFieldNames.map(name => [name, result[name]])));
  } finally { release(); }
}
