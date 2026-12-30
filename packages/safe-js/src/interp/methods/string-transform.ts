import { isFatalSandboxError, resumableBudgetErrors, type Budget } from "../budget.js";
import { retainValues } from "../resources.js";
import { objectToPrimitive, sandboxString, type PrimitiveConversionState } from "../string-coercion.js";
import type { SandboxCallContext, SandboxValue } from "../values.js";

export function callStringTransform(
  receiver: SandboxValue,
  method: "toLowerCase" | "toUpperCase" | "trim" | "trimStart" | "trimEnd",
  budget: Budget,
  context?: SandboxCallContext
): string | Promise<string> {
  const frame = context?.reflectionFrame?.operation === `String.${method}` ? context.reflectionFrame : undefined;
  const state = (frame?.state ?? (typeof receiver === "string" ? {phase: "apply", text: receiver} : {phase: "receiver", value: receiver})) as {
    phase: "receiver" | "string" | "apply" | "result";
    value?: SandboxValue; text?: string; result?: string; conversion?: PrimitiveConversionState;
  };
  if (frame !== undefined) frame.state = state as unknown as SandboxValue;
  const release = retainValues(budget, () => [receiver, state as unknown as SandboxValue]);
  try {
    const result = advance();
    if (typeof result !== "string") return result.finally(release);
    release();
    return result;
  } catch (error) {release(); throw error;}

  function advance(): string | Promise<string> {
    if (state.phase === "receiver") {
      if (state.value !== null && typeof state.value === "object") return objectToPrimitive(
        state.value, budget, context, new Set(), "string", false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}).then(value => {
          state.value = value;
          delete state.conversion;
          state.phase = "string";
          return advance();
        });
      state.phase = "string";
    }
    if (state.phase === "string") {
      try {state.text = sandboxString(state.value, budget, context) as string;}
      catch (error) {
        if (frame?.state === state && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
        throw error;
      }
      delete state.value;
      state.phase = "apply";
    }
    if (state.phase === "apply") {
      state.result = state.text![method]();
      state.phase = "result";
    }
    try {return budget.allocateString(state.result!);}
    catch (error) {
      if (frame?.state === state && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
      throw error;
    }
  }
}
