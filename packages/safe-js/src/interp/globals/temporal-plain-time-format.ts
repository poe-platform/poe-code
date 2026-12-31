import { Temporal as Backend } from "../../intl-data/dist/temporal-engine.js";
import {isFatalSandboxError, resumableBudgetErrors, type Budget} from "../budget.js";
import { retainValues } from "../resources.js";
import type { TemporalPlainTimeFields } from "../temporal-plain-time.js";
import type { SandboxCallContext, SandboxValue } from "../values.js";
import { readTemporalStringOptions, type TemporalStringOptionsState } from "./temporal-string-options.js";

export async function formatTemporalPlainTime(fields: TemporalPlainTimeFields, options: SandboxValue, budget: Budget, context?: SandboxCallContext): Promise<string> {
  const frame = context?.reflectionFrame;
  const state = (frame?.state ?? {phase: "options", index: 0, normalized: Object.create(null)}) as TemporalStringOptionsState & {
    phase: "options" | "format" | "result"; result?: string;
  };
  if (frame !== undefined) frame.state = state;
  const release = retainValues(budget, () => [fields, options, state]);
  try {
    if (state.phase === "options") {
      await readTemporalStringOptions(options, budget, context, false, false, state);
      state.phase = "format";
    }
    if (state.phase === "format") {
      state.result = Backend.PlainTime.from(fields).toString(state.normalized);
      state.phase = "result";
    }
    return budget.allocateString(state.result!);
  } catch (error) {
    if (frame?.state === state && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
    throw error;
  } finally { release(); }
}
