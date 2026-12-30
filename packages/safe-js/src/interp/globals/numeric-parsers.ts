import {isFatalSandboxError, resumableBudgetErrors, type Budget} from "../budget.js";
import { retainValues } from "../resources.js";
import {reflectionMethods} from "../reflection-frame.js";
import { sandboxNumber, objectToPrimitive, type PrimitiveConversionState } from "../string-coercion.js";
import { createSandboxClosure, type SandboxValue, type SandboxPrimitive, type SandboxCallContext } from "../values.js";

type NumericParserState = {primitive?: SandboxPrimitive; text?: string; conversion?: PrimitiveConversionState};

function numericParserInput(value: SandboxValue, progress: NumericParserState, budget: Budget, context?: SandboxCallContext): string | Promise<string> {
  const admit = (primitive: SandboxPrimitive) => {
    progress.primitive = primitive;
    delete progress.conversion;
    if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
    try {return budget.allocateString(String(primitive));}
    catch (error) {
      if (context?.reflectionFrame?.state === progress && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
      throw error;
    }
  };
  if (typeof value === "function") throw new TypeError("Expected a sandbox value.");
  if (Object.hasOwn(progress, "primitive")) return admit(progress.primitive!);
  return value !== null && typeof value === "object"
    ? objectToPrimitive(value, budget, context, new Set(), "string", false,
        progress.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}).then(admit)
    : admit(value);
}

export function createNumericParsers(realmBudget: Budget) {
  const parsers = {
    parseInt: createSandboxClosure({
      sandbox: true,
      name: "parseInt",
      length: 2,
      call: ([value, radix], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const frame = context?.reflectionFrame?.operation === "parseInt" ? context.reflectionFrame : undefined;
        const progress = (frame?.state ?? {}) as NumericParserState;
        if (frame !== undefined) frame.state = progress as unknown as SandboxValue;
        const parse = (text: string): number | Promise<number> => {
          if (progress.text === undefined) {progress.text = text; delete progress.primitive; delete progress.conversion;}
          const release = retainValues(budget, () => [progress as unknown as SandboxValue]);
          let convertedRadix: number | Promise<number>;
          try {
            convertedRadix = sandboxNumber(radix, budget, context, false, progress.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
          } catch (error) {
            release();
            throw error;
          }
          if (typeof convertedRadix === "number") {
            try {
              return globalThis.parseInt(text, convertedRadix);
            } finally {
              release();
            }
          }
          return convertedRadix
            .then((number) => globalThis.parseInt(text, number))
            .finally(release);
        };
        const text = progress.text ?? numericParserInput(value, progress, budget, context);
        return typeof text === "string" ? parse(text) : text.then(parse);
      }
    }),
    parseFloat: createSandboxClosure({
      sandbox: true,
      name: "parseFloat",
      length: 1,
      call: ([value], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const frame = context?.reflectionFrame?.operation === "parseFloat" ? context.reflectionFrame : undefined;
        const progress = (frame?.state ?? {}) as NumericParserState;
        if (frame !== undefined) frame.state = progress as unknown as SandboxValue;
        const text = numericParserInput(value, progress, budget, context);
        return typeof text === "string"
          ? globalThis.parseFloat(text)
          : text.then(globalThis.parseFloat);
      }
    })
  };
  reflectionMethods.set(parsers.parseInt, "parseInt");
  reflectionMethods.set(parsers.parseFloat, "parseFloat");
  return parsers;
}
