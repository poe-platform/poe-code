import { isFatalSandboxError, resumableBudgetErrors, type Budget } from "../budget.js";
import { retainValues } from "../resources.js";
import { objectToPrimitive, sandboxNumber, sandboxString, type PrimitiveConversionState } from "../string-coercion.js";
import type { SandboxCallContext, SandboxValue } from "../values.js";

export function callStringRange(
  receiver: SandboxValue,
  method: "slice" | "substring" | "substr",
  args: readonly SandboxValue[],
  budget: Budget,
  context?: SandboxCallContext
): string | Promise<string> {
  const frame = context?.reflectionFrame?.operation === `String.${method}` ? context.reflectionFrame : undefined;
  const state = (frame?.state ?? (typeof receiver === "string" ? {phase: "start", text: receiver} : {phase: "receiver", value: receiver})) as {
    phase: "receiver" | "string" | "start" | "end" | "apply";
    value?: SandboxValue; text?: string; start?: number; end?: number; conversion?: PrimitiveConversionState;
  };
  if (frame !== undefined) frame.state = state as unknown as SandboxValue;
  const release = retainValues(budget, () => [receiver, ...args, state as unknown as SandboxValue]);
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
      delete state.conversion;
      state.phase = "string";
    }
    if (state.phase === "string") {
      try {state.text = sandboxString(state.value, budget, context) as string;}
      catch (error) {
        if (frame?.state === state && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
        throw error;
      }
      delete state.value;
      state.phase = "start";
    }
    if (state.phase === "start") {
      const start = sandboxNumber(args[0], budget, context, false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
      if (typeof start !== "number") return start.then(value => {
        state.start = value;
        delete state.conversion;
        state.phase = "end";
        return advance();
      });
      state.start = start;
      delete state.conversion;
      state.phase = "end";
    }
    if (state.phase === "end") {
      const end = args[1] === undefined ? undefined : sandboxNumber(args[1], budget, context, false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
      if (end instanceof Promise) return end.then(value => {
        state.end = value;
        delete state.conversion;
        state.phase = "apply";
        return advance();
      });
      state.end = end;
      delete state.conversion;
      state.phase = "apply";
    }
    return budget.allocateString(state.text![method](state.start!, state.end));
  }
}
