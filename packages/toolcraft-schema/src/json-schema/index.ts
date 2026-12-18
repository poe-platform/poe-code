import type { ValidationIssue } from "../validate.js";
import { compileGraph } from "./compiler.js";
import { applySchemaDefaults } from "./defaults.js";
import { createEvaluationBudget, evaluateSchema } from "./evaluate.js";
import type { CompileJsonSchemaOptions, CompiledJsonSchema } from "./types.js";

export type { CompileJsonSchemaOptions, CompiledJsonSchema } from "./types.js";

export function compileJsonSchema(
  schema: unknown,
  options: CompileJsonSchemaOptions = {}
): CompiledJsonSchema {
  const graph = compileGraph(schema, options);
  const defaults = options.applyDefaults === true;
  return {
    validate(value: unknown) {
      const consumeEvaluation = createEvaluationBudget(graph);
      if (defaults) value = applySchemaDefaults(graph, value, consumeEvaluation);
      const result = evaluateSchema(graph, value, consumeEvaluation);
      return result.valid ? { ok: true, value } : { ok: false, issues: result.issues };
    }
  };
}

export function formatIssues(issues: readonly ValidationIssue[]): string {
  return issues
    .map((current) => {
      const path = current.path.length === 0 ? "data" : `data/${current.path.join("/")}`;
      return `${path} ${current.message}`;
    })
    .join(", ");
}
