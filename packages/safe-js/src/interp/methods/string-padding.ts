import { isFatalSandboxError, resumableBudgetErrors, type Budget } from "../budget.js";
import { retainValues } from "../resources.js";
import { objectToPrimitive, sandboxNumber, sandboxString, type PrimitiveConversionState } from "../string-coercion.js";
import type { SandboxCallContext, SandboxValue } from "../values.js";

export function callStringPadding(
  receiver: SandboxValue,
  method: "padStart" | "padEnd",
  args: readonly SandboxValue[],
  budget: Budget,
  context?: SandboxCallContext
): string | Promise<string> {
  const frame = context?.reflectionFrame?.operation === `String.${method}` ? context.reflectionFrame : undefined;
  const state = (frame?.state ?? (typeof receiver === "string" ? {phase: "length", text: receiver} : {phase: "receiver", value: receiver})) as {
    phase: "receiver" | "receiver-string" | "length" | "filler" | "filler-string" | "apply" | "result";
    value?: SandboxValue; text?: string; length?: number; filler?: string; result?: string; conversion?: PrimitiveConversionState;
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
    for (;;) {
      if (state.phase === "receiver" || state.phase === "filler") {
        if (state.value !== null && typeof state.value === "object") return objectToPrimitive(
          state.value, budget, context, new Set(), "string", false,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}).then(value => {
            state.value = value;
            delete state.conversion;
            state.phase = state.phase === "receiver" ? "receiver-string" : "filler-string";
            return advance();
          });
        state.phase = state.phase === "receiver" ? "receiver-string" : "filler-string";
      }
      if (state.phase === "receiver-string" || state.phase === "filler-string") {
        let text: string;
        try {text = sandboxString(state.value, budget, context) as string;}
        catch (error) {
          if (frame?.state === state && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
          throw error;
        }
        delete state.value;
        if (state.phase === "receiver-string") {state.text = text; state.phase = "length";}
        else {state.filler = text; state.phase = "apply";}
      }
      if (state.phase === "length") {
        const length = sandboxNumber(args[0], budget, context, false,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
        if (typeof length !== "number") return length.then(value => {setLength(value); return advance();});
        setLength(length);
        continue;
      }
      if (state.phase === "apply") {
        state.result = state.text![method](state.length!, state.filler);
        state.phase = "result";
      }
      try {return budget.allocateString(state.result!);}
      catch (error) {
        if (frame?.state === state && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
        throw error;
      }
    }
  }

  function setLength(length: number): void {
    delete state.conversion;
    state.length = Number.isNaN(length) || length <= 0 ? 0 : Math.min(Math.trunc(length), Number.MAX_SAFE_INTEGER);
    if (state.length <= state.text!.length) {
      state.filler = undefined;
      state.result = state.text;
      state.phase = "result";
    } else if (args[1] === undefined) {state.filler = " "; state.phase = "apply";}
    else {state.value = args[1]; state.phase = "filler";}
  }
}
