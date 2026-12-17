import { Budget, XanError } from "./budget.js";
import type { RecordRow } from "./csv.js";
import { expressions, truthy } from "./expression.js";

export async function condition(expression: string | undefined, headers: RecordRow | undefined, noHeaders: boolean, budget: Budget): Promise<((row: RecordRow) => Promise<boolean>) | undefined> {
  if (expression === undefined) return undefined;
  const parsed = await expressions(expression, headers, noHeaders, budget);
  if (parsed.length !== 1) throw new XanError('condition requires one expression');
  return async row => {
    const result = truthy(parsed[0]!.evaluate(row));
    const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
    return result;
  };
}
