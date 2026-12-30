import { isFatalSandboxError, resumableBudgetErrors, type Budget } from "../budget.js";
import { retainValues } from "../resources.js";
import { objectToPrimitive, sandboxString, type PrimitiveConversionState } from "../string-coercion.js";
import type { SandboxCallContext, SandboxValue } from "../values.js";

export function callStringWellFormed(
  receiver: SandboxValue,
  method: "isWellFormed" | "toWellFormed",
  budget: Budget,
  context?: SandboxCallContext
): boolean | string | Promise<boolean | string> {
  const frame = context?.reflectionFrame?.operation === `String.${method}` ? context.reflectionFrame : undefined;
  const state = (frame?.state ?? (typeof receiver === "string" ? {phase: "apply", text: receiver} : {phase: "receiver", value: receiver})) as {
    phase: "receiver" | "string" | "apply";
    value?: SandboxValue; text?: string; conversion?: PrimitiveConversionState;
  };
  if (frame !== undefined) frame.state = state as unknown as SandboxValue;
  const release = retainValues(budget, () => [receiver, state as unknown as SandboxValue]);
  try {
    const result = advance();
    if (result instanceof Promise) return result.finally(release);
    release();
    return result;
  } catch (error) {release(); throw error;}

  function advance(): boolean | string | Promise<boolean | string> {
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
    try {
      if (state.phase === "string") {
        state.text = sandboxString(state.value, budget, context) as string;
        delete state.value;
        state.phase = "apply";
      }
      // Repair preserves UTF-16 length, so admission precedes the scan.
      if (method === "toWellFormed") budget.allocateString(state.text!);
      const result = scanStringWellFormed(state.text!, method);
      return typeof result === "string" ? budget.allocateString(result) : result;
    } catch (error) {
      if (frame?.state === state && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
      throw error;
    }
  }
}

function scanStringWellFormed(value: string, method: "isWellFormed" | "toWellFormed"): boolean | string {
  let result = "";
  let spanStart = 0;
  for (let index = 0; index < value.length; index++) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const nextCodeUnit = value.charCodeAt(index + 1);
      if (nextCodeUnit >= 0xdc00 && nextCodeUnit <= 0xdfff) {
        index++;
        continue;
      }
    } else if (codeUnit < 0xdc00 || codeUnit > 0xdfff) {
      continue;
    }
    if (method === "isWellFormed") return false;
    result += value.slice(spanStart, index) + "\ufffd";
    spanStart = index + 1;
  }
  return method === "isWellFormed" ? true : result + value.slice(spanStart);
}
