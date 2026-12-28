import { assertGuestStringCompilation } from "./string-compilation.js";
import type { DynamicFunctionKind, DynamicCompilationProgress } from "../parse/parser.js";
import { createDynamicSource } from "../parse/dynamic-source.js";
import { createInterpretedClosure, type AsyncEvaluationContext, type EvaluateAsyncNode } from "./async.js";

export function compileDynamicFunction(
  context: AsyncEvaluationContext,
  evaluateNode: EvaluateAsyncNode,
  kind: DynamicFunctionKind,
  parameters: string,
  body: string,
  progress?: DynamicCompilationProgress
) {
  assertGuestStringCompilation(context.scope);
  const {node} = createDynamicSource(kind, parameters, body, context.compilation?.owner, progress);
  return createInterpretedClosure(node, {
    ...context, scope: context.scope.globalScope(), inferredName: "anonymous",
    sourceReference: context.sourceReference ?? (context.scope.lookupModuleEnvironment() === undefined
      ? undefined : Object.freeze({referrer: context.scope.lookupModuleId()})),
    functionEnvironment: undefined
  }, evaluateNode);
}
