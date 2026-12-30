import { isFatalSandboxError, resumableBudgetErrors, type Budget } from "../budget.js";
import { retainValues } from "../resources.js";
import { objectToPrimitive, sandboxNumber, sandboxString, type PrimitiveConversionState } from "../string-coercion.js";
import type { SandboxCallContext, SandboxValue } from "../values.js";

export async function callStringRange(
  receiver: SandboxValue,
  method: "slice" | "substring" | "substr",
  args: readonly SandboxValue[],
  budget: Budget,
  context?: SandboxCallContext
): Promise<string> {
  const frame = context?.reflectionFrame?.operation === `String.${method}` ? context.reflectionFrame : undefined;
  const state = (frame?.state ?? {phase: "receiver", value: receiver}) as {
    phase: "receiver" | "string" | "start" | "end" | "apply";
    value?: SandboxValue; text?: string; start?: number; end?: number; conversion?: PrimitiveConversionState;
  };
  if (frame !== undefined) frame.state = state as unknown as SandboxValue;
  const release = retainValues(budget, () => [receiver, ...args, state as unknown as SandboxValue]);
  try {
    if (state.phase === "receiver") {
      if (state.value !== null && typeof state.value === "object") state.value = await objectToPrimitive(
        state.value, budget, context, new Set(), "string", false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
      delete state.conversion;
      state.phase = "string";
    }
    if (state.phase === "string") {
      try {state.text = await sandboxString(state.value, budget, context);}
      catch (error) {
        if (frame?.state === state && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
        throw error;
      }
      delete state.value;
      state.phase = "start";
    }
    if (state.phase === "start") {
      state.start = await sandboxNumber(args[0], budget, context, false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
      delete state.conversion;
      state.phase = "end";
    }
    if (state.phase === "end") {
      state.end = args[1] === undefined ? undefined : await sandboxNumber(args[1], budget, context, false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
      delete state.conversion;
      state.phase = "apply";
    }
    return budget.allocateString(state.text![method](state.start!, state.end));
  } finally {release();}
}
