import type { Budget } from "../budget.js";
import { retainValues } from "../resources.js";
import type { SandboxCallContext, SandboxValue } from "../values.js";
import {readTemporalInputField,readTemporalInputOption,type TemporalFieldState} from "./temporal-input-state.js";

export type TemporalDifferenceOptionsState = {index:number;normalized:Record<string,string|number>;field?:TemporalFieldState};

export async function readTemporalDifferenceOptions(options: SandboxValue, budget: Budget, context?: SandboxCallContext, state:TemporalDifferenceOptionsState={index:0,normalized:Object.create(null)}) {
  if (options !== undefined && (options === null || typeof options !== "object"))
    throw new TypeError("Temporal difference options must be an object.");
  const normalized=state.normalized;
  const release = retainValues(budget, () => [options, state]);
  try {
    const keys=["largestUnit","roundingIncrement","roundingMode","smallestUnit"];
    while(state.index<keys.length) {
      const name=keys[state.index]!,field=state.field ??= {phase:"get",cursor:0};
      const current=options===undefined?undefined:name==="roundingIncrement"
        ?await readTemporalInputField(options,name,budget,context,field)
        :await readTemporalInputOption(options,name,budget,context,field);
      if(current===undefined){delete state.field;state.index++;continue;}
      if (name === "roundingIncrement") {
        const increment = current as number;
        if (!Number.isFinite(increment) || increment < 1 || increment > 1000000000)
          throw new RangeError("Invalid Temporal rounding increment.");
        normalized[name] = increment;
      } else {
        const text = current as string;
        if (name === "roundingMode") {
          if (!["ceil", "floor", "expand", "trunc", "halfCeil", "halfFloor", "halfExpand", "halfTrunc", "halfEven"].includes(text))
            throw new RangeError("Invalid Temporal rounding mode.");
          normalized[name] = text;
        } else {
          // Category and cross-option checks follow all independently valid reads.
          const unit = text.endsWith("s") ? text.slice(0, -1) : text;
          if (!["year", "month", "week", "day", "hour", "minute", "second", "millisecond", "microsecond", "nanosecond", "auto"].includes(unit)
            || (unit === "auto" && text !== "auto"))
            throw new RangeError("Invalid Temporal difference unit.");
          normalized[name] = unit;
        }
      }
      delete state.field;state.index++;
    }
    // The backend accepts smallestUnit: auto, unlike GetDifferenceSettings.
    if (normalized.smallestUnit === "auto") throw new RangeError("Invalid smallest Temporal difference unit.");
    return normalized;
  } finally { release(); }
}
