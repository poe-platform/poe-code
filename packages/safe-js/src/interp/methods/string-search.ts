import { types } from "#safe-js-platform";
import { isFatalSandboxError, resumableBudgetErrors, type Budget } from "../budget.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import type { PropertyOperationState } from "../property-operation-state.js";
import { retainValues } from "../resources.js";
import { objectToPrimitive, sandboxNumber, sandboxString, type PrimitiveConversionState } from "../string-coercion.js";
import { isSandboxRegex, type SandboxCallContext, type SandboxValue } from "../values.js";

export function callStringSearch(
  receiver: SandboxValue,
  method: "startsWith" | "endsWith" | "includes" | "indexOf" | "lastIndexOf",
  args: readonly SandboxValue[],
  budget: Budget,
  context?: SandboxCallContext
): boolean | number | Promise<boolean | number> {
  const frame = context?.reflectionFrame?.operation === `String.${method}` ? context.reflectionFrame : undefined;
  const state = (frame?.state ?? (typeof receiver === "string" ? {phase: "match", text: receiver} : {phase: "receiver", value: receiver})) as {
    phase: "receiver" | "receiver-string" | "match" | "search" | "search-string" | "position" | "apply";
    value?: SandboxValue; text?: string; search?: string; position?: number;
    conversion?: PrimitiveConversionState; property?: PropertyOperationState;
  };
  if (frame !== undefined) frame.state = state as unknown as SandboxValue;
  const release = retainValues(budget, () => [receiver, ...args, state as unknown as SandboxValue]);
  try {
    const result = advance();
    if (result instanceof Promise) return result.finally(release);
    release();
    return result;
  } catch (error) {release(); throw error;}

  function advance(): boolean | number | Promise<boolean | number> {
    for (;;) {
      if (state.phase === "receiver" || state.phase === "search") {
        if (state.value !== null && typeof state.value === "object") return objectToPrimitive(
          state.value, budget, context, new Set(), "string", false,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}).then(value => {
            state.value = value;
            delete state.conversion;
            state.phase = state.phase === "receiver" ? "receiver-string" : "search-string";
            return advance();
          });
        state.phase = state.phase === "receiver" ? "receiver-string" : "search-string";
      }
      if (state.phase === "receiver-string" || state.phase === "search-string") {
        let text: string;
        try {text = sandboxString(state.value, budget, context) as string;}
        catch (error) {
          if (frame?.state === state && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
          throw error;
        }
        delete state.value;
        if (state.phase === "receiver-string") {state.text = text; state.phase = "match";}
        else {state.search = text; state.phase = "position";}
      }
      if (state.phase === "match") {
        const search = args[0];
        if (types.isRegExp(search)) throw new TypeError("String search does not accept unbranded host RegExp values.");
        if (method !== "indexOf" && method !== "lastIndexOf" && search !== null && typeof search === "object") {
          const property = state.property ??= {phase: "init"};
          const match = context?.getProperty !== undefined
            ? context.getProperty(search, Symbol.match, context.sourceReference, property)
            : sandboxGetProperty(search, Symbol.match, search, budget, context, undefined, property);
          if (match instanceof Promise) return match.then(value => {setMatch(value); return advance();});
          setMatch(match);
        } else setMatch(false);
        continue;
      }
      if (state.phase === "position") {
        const position = args[1] === undefined ? undefined : sandboxNumber(args[1], budget, context, false,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
        if (position instanceof Promise) return position.then(value => {
          state.position = value;
          delete state.conversion;
          state.phase = "apply";
          return advance();
        });
        state.position = position;
        delete state.conversion;
        state.phase = "apply";
      }
      return state.text![method](state.search!, state.position);
    }
  }

  function setMatch(match: SandboxValue): void {
    if (match === undefined ? isSandboxRegex(args[0]) : Boolean(match))
      throw new TypeError("String search does not accept a RegExp.");
    delete state.property;
    if (typeof args[0] === "string") {state.search = args[0]; state.phase = "position";}
    else {state.value = args[0]; state.phase = "search";}
  }
}
