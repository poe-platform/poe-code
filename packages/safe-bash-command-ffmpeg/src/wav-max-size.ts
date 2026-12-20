import type { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { parseFilterExpressionSteps } from "./filter-expression.js";

export function parseWavMaxSize(expression: string, budget: MediaBudgetTracker): number {
  if (expression.length > 4096) return NaN;
  const bytes = expression.length * 2;
  budget.allocateMemory(bytes);
  const work = parseFilterExpressionSteps(expression, "-max_size", {});
  try {
    budget.checkCpu();
    // The parser yields every 1024 evaluations and caps nesting at 64.
    // Numeric options must finish within one bounded slice of work.
    let step: IteratorResult<void, number>;
    try { step = work.next(); }
    catch { return NaN; }
    budget.checkCpu();
    return step.done ? step.value : NaN;
  } finally {
    work.return(0);
    budget.releaseMemory(bytes);
  }
}
