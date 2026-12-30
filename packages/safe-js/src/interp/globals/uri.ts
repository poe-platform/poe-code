import {isFatalSandboxError, resumableBudgetErrors, type Budget} from "../budget.js";
import {objectToPrimitive, type PrimitiveConversionState} from "../string-coercion.js";
import { registerIntrinsicFunction } from "../object-model.js";
import {reflectionMethods} from "../reflection-frame.js";
import {retainValues} from "../resources.js";
import { createSandboxClosure, type SandboxClosure, type SandboxPrimitive, type SandboxValue } from "../values.js";

const conversions = { encodeURI, encodeURIComponent, decodeURI, decodeURIComponent, escape, unescape };
type UriState = {index: number; primitive?: SandboxPrimitive; conversion?: PrimitiveConversionState; text?: string; result?: string};

export function createUriGlobals(realmBudget: Budget): Record<keyof typeof conversions, SandboxClosure> {
  return Object.fromEntries((Object.keys(conversions) as Array<keyof typeof conversions>).map(name => {
    const closure = createSandboxClosure({
      sandbox: true,
      guest: true,
      name,
      length: 1,
      call: ([value], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const frame = context?.reflectionFrame?.operation === name ? context.reflectionFrame : undefined;
        const progress = (frame?.state ?? {index: 0}) as UriState;
        if (frame !== undefined) frame.state = progress as unknown as SandboxValue;
        const release = retainValues(budget, () => [progress as unknown as SandboxValue]);
        const admit = (primitive: SandboxPrimitive): string => {
          progress.primitive = primitive;
          delete progress.conversion;
          if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
          progress.text = budget.allocateString(String(primitive));
          delete progress.primitive;
          return progress.text;
        };
        const convert = (text: string): string => {
          while (progress.index < text.length) {budget.visitNode(); progress.index++;}
          progress.result ??= conversions[name](text);
          return budget.allocateString(progress.result);
        };
        const failed = (error: unknown): never => {
          if (frame?.state === progress && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
          throw error;
        };
        try {
          if (typeof value === "function") throw new TypeError("Expected a sandbox value.");
          const text = progress.text ?? (Object.hasOwn(progress, "primitive") ? admit(progress.primitive!)
            : value !== null && typeof value === "object" ? objectToPrimitive(value, budget, context, new Set(), "string", false,
              progress.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}).then(admit) : admit(value));
          if (typeof text !== "string") return text.then(convert).catch(failed).finally(release);
          const result = convert(text);
          release();
          return result;
        } catch (error) {release(); return failed(error);}
      }
    });
    reflectionMethods.set(closure, name);
    registerIntrinsicFunction(realmBudget, closure);
    return [name, closure];
  })) as Record<keyof typeof conversions, SandboxClosure>;
}
