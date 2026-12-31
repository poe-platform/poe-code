import type { Temporal as Backend } from "../../intl-data/dist/temporal-engine.js";
import type { Budget } from "../budget.js";
import { retainValues } from "../resources.js";
import {readTemporalInputField, readTemporalInputOption, type TemporalFieldState} from "./temporal-input-state.js";
import type { SandboxCallContext, SandboxValue } from "../values.js";

export type TemporalRoundingState<T extends Backend.TimeUnit | "day"> = {
  index: number;
  normalized: {smallestUnit?: T; roundingIncrement?: number; roundingMode?: Backend.RoundingOptions<T>["roundingMode"]};
  field?: TemporalFieldState;
};

export async function readTemporalRoundingOptions<T extends Backend.TimeUnit | "day">(options: SandboxValue, units: readonly T[], budget: Budget, context?: SandboxCallContext, state: TemporalRoundingState<T> = {index: 0, normalized: Object.create(null)}): Promise<Backend.RoundingOptions<T>> {
  if (typeof options !== "string" && (options === null || typeof options !== "object"))
    throw new TypeError("Temporal round requires a unit string or options object.");
  const normalized = state.normalized;
  const release = retainValues(budget, () => [options, state]);
  try {
    const keys = ["roundingIncrement", "roundingMode", "smallestUnit"] as const;
    while (state.index < keys.length) {
      const key = keys[state.index]!;
      const field = state.field ??= {phase: "get", cursor: 0};
      if (typeof options === "string" && field.phase === "get") {
        field.current = key === "smallestUnit" ? options : undefined;
        field.phase = field.current === undefined ? "done" : "convert";
      }
      const current = key === "roundingIncrement"
        ? await readTemporalInputField(options, key, budget, context, field)
        : await readTemporalInputOption(options, key, budget, context, field);
      if (current === undefined) {
        if (key === "smallestUnit") throw new RangeError("Temporal round requires smallestUnit.");
        delete state.field; state.index++;
        continue;
      }
      if (key === "roundingIncrement") {
        const number = current as number;
        if (!Number.isFinite(number) || number < 1 || number > 1000000000)
          throw new RangeError("Invalid Temporal rounding increment.");
        normalized.roundingIncrement = number;
      } else {
        const text = current as string;
        if (key === "roundingMode") {
          const mode = (["ceil", "floor", "expand", "trunc", "halfCeil", "halfFloor", "halfExpand", "halfTrunc", "halfEven"] as const).find(mode => mode === text);
          if (mode === undefined) throw new RangeError("Invalid Temporal rounding mode.");
          normalized.roundingMode = mode;
        } else {
          const unit = units.find(unit => text === unit || text === `${unit}s`);
          if (unit === undefined) throw new RangeError("Invalid Temporal rounding unit.");
          normalized.smallestUnit = unit;
        }
      }
      delete state.field; state.index++;
    }
    return normalized;
  } finally { release(); }
}
