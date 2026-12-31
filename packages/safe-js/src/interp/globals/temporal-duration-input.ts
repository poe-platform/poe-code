import { Temporal as TemporalBackend } from "../../intl-data/dist/temporal-engine.js";
import type { Budget } from "../budget.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import { retainValues } from "../resources.js";
import { sandboxNumber, type PrimitiveConversionState } from "../string-coercion.js";
import type {PropertyOperationState} from "../property-operation-state.js";
import { isSandboxTemporalDuration, temporalDurationFields, type SandboxTemporalDuration } from "../temporal-duration.js";
import type { SandboxCallContext, SandboxValue } from "../values.js";

export type TemporalDurationInputState = {
  phase: "input" | "fields" | "done";
  index: number;
  cursor: number;
  fields: Record<string,number>;
  source?: string;
  current?: SandboxValue;
  property?: PropertyOperationState;
  conversion?: PrimitiveConversionState;
  result?: SandboxTemporalDuration;
  lookup?: {value?: SandboxValue; depth?: number};
};

export async function readTemporalDuration(input: SandboxValue, budget: Budget, context?: SandboxCallContext, progress?: TemporalDurationInputState): Promise<TemporalBackend.Duration> {
  const frame = context?.reflectionFrame?.operation === "Temporal.Duration.from" ? context.reflectionFrame : undefined;
  const state = (progress ?? frame?.state ?? {phase: "input", index: 0, cursor: 0, fields: Object.create(null)}) as TemporalDurationInputState;
  if (frame !== undefined) frame.state = state as unknown as SandboxValue;
  if (isSandboxTemporalDuration(input)) {
    state.phase = "done";
    return TemporalBackend.Duration.from(temporalDurationFields(input));
  }
  if (typeof input === "string") {
    state.source = input;
    budget.allocateString(input);
    while (state.cursor < input.length) {budget.visitNode(); state.cursor++;}
    const result = TemporalBackend.Duration.from(input);
    state.phase = "done";
    return result;
  }
  state.phase = "fields";
  return TemporalBackend.Duration.from(await readTemporalPartialDuration(input, budget, context, state));
}

export async function readTemporalPartialDuration(input: SandboxValue, budget: Budget, context?: SandboxCallContext, progress?: TemporalDurationInputState): Promise<Record<string, number>> {
  if (input === null || typeof input !== "object") throw new TypeError("Partial Duration requires an object.");
  const frame = context?.reflectionFrame;
  const saved = frame?.operation === "Temporal.Duration.from" || frame?.operation === "Temporal.Duration.with" ? frame : undefined;
  const state = (progress ?? saved?.state ?? {phase: "fields", index: 0, cursor: 0, fields: Object.create(null)}) as TemporalDurationInputState;
  if (saved !== undefined) saved.state = state as unknown as SandboxValue;
  const fields = state.fields;
  const release = retainValues(budget,()=>[input,state]);
  try {
    const keys = ["days","hours","microseconds","milliseconds","minutes","months","nanoseconds","seconds","weeks","years"];
    while (state.index < keys.length) {
      const name = keys[state.index]!;
      if (!Object.hasOwn(state, "current")) {
        state.current = await sandboxGetProperty(input,name,input,budget,context,undefined,state.property ??= {phase:"init"});
        delete state.property;
      }
      if (state.current !== undefined) {
        const number = await sandboxNumber(state.current,budget,context,false,
          state.conversion ??= {phase:"exotic-get",index:0,hook:undefined});
        if (!Number.isInteger(number)) throw new RangeError("Duration fields must be finite integers.");
        fields[name] = number === 0 ? 0 : number;
      }
      delete state.current;
      delete state.conversion;
      state.index++;
    }
    if (Object.keys(fields).length === 0) throw new TypeError("Partial Duration requires at least one field.");
    state.phase = "done";
    return fields;
  } finally { release(); }
}
