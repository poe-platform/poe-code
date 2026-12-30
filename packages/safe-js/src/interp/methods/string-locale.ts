import { isFatalSandboxError, resumableBudgetErrors, type Budget } from "../budget.js";
import { canonicalizeGuestLocales, type LocaleListState } from "../intl-options.js";
import { readCollatorOptions, type CollatorOptionsState } from "../intl-collator.js";
import { retainValues } from "../resources.js";
import { objectToPrimitive, sandboxString, type PrimitiveConversionState } from "../string-coercion.js";
import type { SandboxCallContext, SandboxValue } from "../values.js";

export async function callStringLocale(receiver: SandboxValue, method: "toLocaleLowerCase" | "toLocaleUpperCase" | "localeCompare",
  args: readonly SandboxValue[], budget: Budget, context?: SandboxCallContext): Promise<string | number> {
  const frame = context?.reflectionFrame?.operation === `String.${method}` ? context.reflectionFrame : undefined;
  const state = (frame?.state ?? {phase: typeof receiver === "string" ? "comparison" : "receiver", index: 0,
    ...(typeof receiver === "string" ? {text: receiver} : {value: receiver})}) as {
    phase: string; index: number; value?: SandboxValue; text?: string; comparison?: string; result?: string;
    conversion?: PrimitiveConversionState; locales?: LocaleListState; options?: CollatorOptionsState;
  };
  if (frame !== undefined) frame.state = state;
  const release = retainValues(budget, () => [receiver, state]);
  try {
    if (state.phase === "receiver") {
      if (state.value !== null && typeof state.value === "object") state.value = await objectToPrimitive(
        state.value, budget, context, new Set(), "string", false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
      delete state.conversion;
      state.phase = "receiver-string";
    }
    if (state.phase === "receiver-string") {
      try { state.text = sandboxString(state.value, budget, context) as string; }
      catch (error) {
        if (frame?.state === state && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
        throw error;
      }
      delete state.value;
      state.phase = "comparison";
    }
    if (state.phase === "comparison") {
      if (method === "localeCompare") {
        state.value = args[0] !== null && typeof args[0] === "object" ? await objectToPrimitive(
          args[0], budget, context, new Set(), "string", false,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : args[0];
        delete state.conversion;
        state.phase = "comparison-string";
      } else state.phase = "locales";
    }
    if (state.phase === "comparison-string") {
      try { state.comparison = sandboxString(state.value, budget, context) as string; }
      catch (error) {
        if (frame?.state === state && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
        throw error;
      }
      delete state.value;
      state.phase = "locales";
    }
    const primitiveLocales = method === "localeCompare" && context?.getProperty === undefined &&
      (args[1] === undefined || typeof args[1] === "string");
    if (state.phase === "locales") {
      state.locales ??= {phase: "init", locales: [], length: 0, index: 0, cursor: 0};
      if (primitiveLocales) state.locales.locales = Intl.getCanonicalLocales(args[1] as string | undefined);
      // Case mapping validates the entire list, even though it uses only its first entry.
      else await canonicalizeGuestLocales(args[method === "localeCompare" ? 1 : 0], budget, context, state.locales);
      state.phase = method === "localeCompare" && !(primitiveLocales && args[2] === undefined) ? "options" : "charge";
    }
    if (state.phase === "options") {
      if (args[2] === null) return Reflect.apply(String.prototype.localeCompare, state.text!, [state.comparison, state.locales!.locales, null]);
      await readCollatorOptions(args[2], budget, context, (key, text) => {
        Reflect.apply(String.prototype.localeCompare, "", ["", [], {[key]: text}]);
      }, state.options ??= {phase: "init", index: 0, options: Object.create(null)});
      state.phase = "charge";
    }
    if (state.phase === "charge") {
      while (state.index < state.text!.length + (state.comparison?.length ?? 0)) {budget.visitNode(); state.index++;}
      if (method === "localeCompare") return Reflect.apply(String.prototype.localeCompare, state.text!,
        [state.comparison, state.locales!.locales, state.options?.options]);
      state.result = Reflect.apply(String.prototype[method], state.text!, [state.locales!.locales]);
      state.phase = "result";
    }
    try { return budget.allocateString(state.result!); }
    catch (error) {
      if (frame?.state === state && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
      throw error;
    }
  } finally {release();}
}
