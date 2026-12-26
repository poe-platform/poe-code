import type { Budget } from "./budget.js";
import type { CompletionResult, EvaluationResult } from "./exceptions.js";
import { retainValues } from "./resources.js";
import type { SandboxValue } from "./values.js";

export type StatementCompletionState<T = SandboxValue> = {hasValue: boolean; value: T};
export type StatementCompletionContext = {
  budget: Budget;
  generatorYield?: unknown;
  generatorResume?: {completed?: boolean};
  statementCompletions?: ReadonlyMap<number, StatementCompletionState>;
  restoredStatementCompletions?: ReadonlyMap<number, StatementCompletionState>;
};

/** Retain the last non-empty statement value while evaluating an eval script. */
export class StatementCompletion {
  private readonly state: StatementCompletionState;
  readonly close: () => void;

  constructor(context: StatementCompletionContext, node: {nodeId?: number}, hasValue = false) {
    const restored = context.generatorResume !== undefined && context.generatorResume.completed !== true && node.nodeId !== undefined
      ? context.restoredStatementCompletions?.get(node.nodeId) : undefined;
    this.state = restored === undefined ? {hasValue, value: undefined} : {...restored};
    const previous = context.statementCompletions;
    if (context.generatorYield !== undefined && node.nodeId !== undefined)
      context.statementCompletions = new Map([...(previous ?? []), [node.nodeId, this.state]]);
    const release = retainValues(context.budget, () => [this.state.value]);
    this.close = () => {release();context.statementCompletions = previous;};
  }

  update<TError>(result: EvaluationResult<TError>): EvaluationResult<TError> {
    if (result.kind === "error") return result;
    if (result.hasValue) {
      this.state.hasValue = true;
      this.state.value = result.value;
    } else if (this.state.hasValue && (result.kind === "break" || result.kind === "continue")) {
      return {...result, hasValue: true, value: this.state.value};
    }
    return result;
  }

  normal(): CompletionResult {
    return {kind: "normal", hasValue: this.state.hasValue, value: this.state.value};
  }
}
