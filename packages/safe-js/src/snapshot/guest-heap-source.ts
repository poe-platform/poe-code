import { createExecutionRoot } from "../parse/execution-root.js";
import {builtinSources} from "../parse/function-source.js";
import type { CompileOwner } from "../interp/budget.js";
import type { ParseResult } from "../parse.js";
import { ParseError } from "../parse/format-error.js";
import { createSourceModule, createModuleSource, createDynamicSource, createEvalSource, type DynamicSource, type EvalSourceContext } from "../parse/dynamic-source.js";
import { SnapshotValidationError } from "./validation.js";
import { isConstructibleGuestFunction, validateGuestFunctionAst } from "./guest-ast-validation.js";
import { validateTemplateObjects } from "./template-validation.js";
import { validateGuestHeapGraphs } from "./guest-heap-validation.js";

export function validateGuestHeapSource(heap: Record<string, unknown>, ast: unknown, owner?: CompileOwner): void {
  const entries = Object.entries(heap);
  const closures = entries.filter(([, value]) =>
    value !== null && typeof value === "object" && (["guest-function", "guest-class", "guest-generator"].includes(String((value as Record<string, unknown>).kind)) ||
      (value as Record<string, unknown>).templateNodeId !== undefined));
  const dynamicSources = new Map<number, DynamicSource>();
  for (const [id, value] of entries) {
    const record = value as Record<string, unknown>;
    if (record.kind === "builtin-source") {
      const source = builtinSources.get(String(record.name));
      if (source === undefined) throw new TypeError("Unknown built-in source revision.");
      dynamicSources.set(Number(id), source);
    }
    if (record.kind === "guest-source" || record.kind === "guest-script") {
      try {
        const compiled = record.kind === "guest-script"
          ? createEvalSource(record.body as string, record.context as EvalSourceContext, owner, undefined, {admittedSource: true})
          : record.functionKind === "source-module" ? createSourceModule(record.body as string, owner, undefined, undefined, true)
          : record.functionKind === "module" ? createModuleSource(record.body as string, owner, true)
          : createDynamicSource(record.functionKind as Exclude<DynamicSource["kind"], "eval" | "module" | "source-module">,
            record.parameters as string, record.body as string, owner, undefined, true);
        dynamicSources.set(Number(id), compiled.source);
      } catch (error) {
        if (!(error instanceof SyntaxError) && !(error instanceof ParseError)) throw error;
        throw new SnapshotValidationError("invalidValue", `$.heap[${JSON.stringify(id)}]`, error.message);
      }
    }
  }
  if (closures.length > 0) {
    const constructibility = new Map<string, boolean>();
    const functions = new Map<number, Record<string, unknown>>();
    if (ast !== null && typeof ast === "object" && "type" in ast && ast.type === "Module")
      functions.set(0, createExecutionRoot(ast as import("../parse/parser.js").Module));
    const pending: unknown[] = [ast];
    while (pending.length > 0) {
      const value = pending.pop();
      if (value === null || typeof value !== "object") continue;
      const node = value as Record<string, unknown>;
      if (typeof node.nodeId === "number" && node.type !== "Module") {
        functions.set(node.nodeId, node);
      }
      for (const entry of Object.values(node)) pending.push(entry);
    }
    for (const [id, value] of closures) {
      const record = value as Record<string, unknown>;
      if (record.kind === "guest-array") continue;
      const nodes = record.dynamicSource === undefined ? functions
        : dynamicSources.get((record.dynamicSource as {id: number}).id)!.nodes;
      const origin = nodes.get(record.astNodeId as number);
      try {
        validateGuestFunctionAst(record, origin, heap, callee =>
          (callee.dynamicSource === undefined ? functions : dynamicSources.get((callee.dynamicSource as {id: number}).id)!.nodes).get(callee.astNodeId as number));
        if (record.kind === "guest-function") constructibility.set(id, isConstructibleGuestFunction(origin as unknown as Record<string, unknown>, record));
      }
      catch (error) {
        throw new SnapshotValidationError("invalidValue", `$.heap[${JSON.stringify(id)}].astNodeId`, error instanceof Error ? error.message : String(error));
      }
    }
    validateGuestHeapGraphs(heap, constructibility);
    try { validateTemplateObjects(heap, functions.values() as Iterable<ParseResult>, dynamicSources); }
    catch (error) { throw new SnapshotValidationError("invalidValue", "$.heap", String(error)); }
  }
}
