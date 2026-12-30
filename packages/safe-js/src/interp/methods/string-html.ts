import { isFatalSandboxError, resumableBudgetErrors, type Budget } from "../budget.js";
import { retainValues } from "../resources.js";
import { objectToPrimitive, sandboxString, type PrimitiveConversionState } from "../string-coercion.js";
import type { SandboxCallContext, SandboxValue } from "../values.js";

export const stringHtmlMethods = {
  anchor: ["a", "name"],
  big: ["big", ""],
  blink: ["blink", ""],
  bold: ["b", ""],
  fixed: ["tt", ""],
  fontcolor: ["font", "color"],
  fontsize: ["font", "size"],
  italics: ["i", ""],
  link: ["a", "href"],
  small: ["small", ""],
  strike: ["strike", ""],
  sub: ["sub", ""],
  sup: ["sup", ""]
} as const;

export async function createStringHtml(
  receiver: SandboxValue,
  method: keyof typeof stringHtmlMethods,
  argument: SandboxValue,
  budget: Budget,
  context?: SandboxCallContext
): Promise<string> {
  const [tag, attributeName] = stringHtmlMethods[method];
  const frame = context?.reflectionFrame?.operation === `String.${method}` ? context.reflectionFrame : undefined;
  const state = (frame?.state ?? (typeof receiver === "string"
    ? attributeName === "" ? {phase: "charge", text: receiver, attribute: "", index: 0}
      : {phase: "attribute", text: receiver, value: argument}
    : {phase: "receiver", value: receiver})) as {
    phase: "receiver" | "receiver-string" | "attribute" | "attribute-string" | "charge" | "apply" | "result";
    value?: SandboxValue; text?: string; attribute?: string; index?: number; result?: string; conversion?: PrimitiveConversionState;
  };
  if (frame !== undefined) frame.state = state as unknown as SandboxValue;
  const release = retainValues(budget, () => [receiver, argument, state as unknown as SandboxValue]);
  try {
    for (;;) {
      if (state.phase === "receiver" || state.phase === "attribute") {
        if (state.value !== null && typeof state.value === "object") state.value = await objectToPrimitive(
          state.value, budget, context, new Set(), "string", false,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
        delete state.conversion;
        state.phase = state.phase === "receiver" ? "receiver-string" : "attribute-string";
      }
      if (state.phase === "receiver-string" || state.phase === "attribute-string") {
        let text: string;
        try {text = sandboxString(state.value, budget, context) as string;}
        catch (error) {
          if (frame?.state === state && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
          throw error;
        }
        delete state.value;
        if (state.phase === "receiver-string") {
          state.text = text;
          if (attributeName !== "") {state.value = argument; state.phase = "attribute"; continue;}
          state.attribute = "";
        } else state.attribute = text;
        state.index = 0;
        state.phase = "charge";
      }
      if (state.phase === "charge") {
        while (state.index! < state.text!.length + state.attribute!.length) {budget.visitNode(); state.index!++;}
        state.phase = "apply";
      }
      if (state.phase === "apply") {
        const opening = attributeName === "" ? `<${tag}>` : `<${tag} ${attributeName}="${state.attribute!.replaceAll('"', "&quot;")}">`;
        state.result = `${opening}${state.text}</${tag}>`;
        state.phase = "result";
      }
      try {return budget.allocateString(state.result!);}
      catch (error) {
        if (frame?.state === state && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
        throw error;
      }
    }
  } finally { release(); }
}
