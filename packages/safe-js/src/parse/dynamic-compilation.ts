import {SandboxError, type CompileOwner} from "../interp/budget.js";
import {CompileScope, RegexCompileGuard, type RegexCompileProgress, type CompilationTask} from "../interp/regex/compile-guard.js";
import {createRegexParseState, parseRegex, type RegexParseState} from "../interp/regex/parse.js";
import type {EvalSourceContext} from "./function-source.js";
import type {DynamicFunctionKind, FunctionExpression, Module, ParsedSourceModule} from "./parser.js";

export type DynamicCompilationInput = {body: string} & (
  {kind: "eval"; context: EvalSourceContext; compactAst?: true} |
  {kind: "module"; compactAst?: true; sharedPositions?: true} |
  {kind: "executable"; importSpecifiers?: string[]} |
  {kind: DynamicFunctionKind; parameters: string}
);
export type DynamicCompilationProgress = {
  index: number;
  parsing?: boolean;
  syntax?: DynamicCompilationInput;
  task?: number;
  operation?: number;
  allocation?: true;
  scan?: number;
  scratch?: number;
  guard?: RegexCompileProgress;
  parser?: RegexParseState;
};
export type DynamicCompilationSyntax = {
  tasks: CompilationTask[];
  result?: {node: Module; strict: boolean} | FunctionExpression | Module | ParsedSourceModule;
  error?: unknown;
};
export const dynamicCompilations = new WeakSet<object>();
export const compilationSyntax = new WeakMap<DynamicCompilationProgress, DynamicCompilationSyntax>();

// Syntax is built once after its source charge. RegExp grammar work uses the
// same saved parser frames as RegExp(), before any compiled code is published.
export function finishDynamicCompilation(progress: DynamicCompilationProgress, syntax: DynamicCompilationSyntax, owner?: CompileOwner, admittedSource = false): void {
  const scratch = syntax.tasks.some(task => task.scratch) ? owner?.budget.createCompileTicket(owner) : undefined;
  try {
    if (scratch !== undefined) owner!.budget.resizeCompileTicket(scratch, progress.scratch ?? 0);
    for (; (progress.task ?? 0) < syntax.tasks.length; progress.task = (progress.task ?? 0) + 1) {
      const task = syntax.tasks[progress.task ?? 0];
      if (task.nesting !== undefined) {
        if (task.nesting.depth >= (owner?.budget.limits.maxCallDepth ?? Infinity)) throw new Error(task.nesting.message);
        continue;
      }
      const scope = new CompileScope(owner, undefined, undefined, admittedSource);
      const state = progress.guard ??= {allocations: 0, depth: 0, work: 0};
      const guard = new RegexCompileGuard(scope, state);
      try {
        guard.allocate(0);
        for (; (progress.operation ?? 0) < task.operations.length; progress.operation = (progress.operation ?? 0) + 1) {
          guard.drain();
          const operation = task.operations[progress.operation ?? 0];
          if (operation.kind === "length" || operation.kind === "flags") guard.checkLength(operation.units, operation.kind === "flags");
          else if (operation.kind === "work") guard.work(operation.units);
          else if (operation.kind === "scan" || operation.kind === "scan-flags") {
            while ((progress.scan ?? 0) < operation.units) {
              guard.drain();
              guard.checkLength(operation.from + (progress.scan ?? 0), operation.kind === "scan-flags");
              guard.work(1);
              progress.scan = (progress.scan ?? 0) + 1;
            }
            guard.drain();
            delete progress.scan;
          } else {
            if (!progress.allocation) {
              guard.checkAllocation(operation.units);
              guard.work(operation.units);
              progress.allocation = true;
            }
            guard.drain();
            guard.admitAllocation(operation.units);
            delete progress.allocation;
          }
        }
        guard.drain();
        if (task.literal !== undefined) {
          const {raw, line, column} = task.literal;
          const slash = raw.lastIndexOf("/");
          try {
            parseRegex(raw.slice(1, slash), raw.slice(slash + 1), scope, 0, progress.parser ??= createRegexParseState());
          } catch (error) {
            if (error instanceof SyntaxError) {
              const marker = error.message.lastIndexOf(" at position ");
              const position = marker < 0 ? NaN : Number(error.message.slice(marker + 13));
              if (Number.isSafeInteger(position) && position >= 0)
                throw new Error(`${error.message.slice(0, marker)} at line ${line}, column ${column + slash + 1 + position}.`);
            }
            throw error;
          }
        }
        // Scanner token storage remains live until the whole syntax pass ends;
        // literal preflight and grammar scratch end with this literal.
        guard.close();
        if (task.scratch) {
          const retained = (progress.scratch ?? 0) + state.allocations;
          if (scratch !== undefined) owner!.budget.resizeCompileTicket(scratch, retained);
          progress.scratch = retained;
        }
        delete progress.guard;
        delete progress.operation;
        delete progress.parser;
      } finally { scope.dispose(); }
    }
    if (syntax.error !== undefined) throw syntax.error;
    progress.parsing = true;
    delete progress.syntax;
    delete progress.task;
    delete progress.scratch;
    compilationSyntax.delete(progress);
  } catch (error) {
    if (!(error instanceof SandboxError) || error.code !== "budgetExceeded") compilationSyntax.delete(progress);
    throw error;
  } finally {
    if (scratch !== undefined) owner!.budget.discardCompileTicket(scratch);
  }
}
