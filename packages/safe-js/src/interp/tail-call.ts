import {constructionStates, finishClassConstruction} from "./construction-state.js";
import type {SandboxValue} from "./values.js";
import type {CallExpression, FunctionNode, ParseResult, Statement, TaggedTemplateExpression} from "../parse/parser.js";
import {functionStrictness} from "../parse/function-source.js";
import type {Budget} from "./budget.js";
import {activeFunctionRealmPrototypes,getFunctionRealm,intrinsicRealmContexts} from "./function-realm.js";

const positions = new WeakMap<FunctionNode, ReadonlySet<CallExpression | TaggedTemplateExpression>>();

// IsInTailPosition / HasCallInTailPosition. Only the final expression of a
// return can discard its caller; cleanup and disposal still require a frame.
export function tailCallPositions(fn: FunctionNode): ReadonlySet<CallExpression | TaggedTemplateExpression> {
  const cached = positions.get(fn);
  if (cached !== undefined) return cached;
  const calls = new Set<CallExpression | TaggedTemplateExpression>();
  positions.set(fn, calls);
  if (functionStrictness.get(fn) === false || fn.async || ("generator" in fn && fn.generator)) return calls;
  const pending: Array<{node: ParseResult; expression: boolean}> = [{node: fn.body, expression: fn.body.type !== "BlockStatement"}];
  const statements = (body: readonly Statement[]) => {
    for (const node of body) {
      if (node.type === "VariableDeclaration" && node.disposal !== undefined) break;
      pending.push({node, expression: false});
    }
  };
  while (pending.length > 0) {
    const {node, expression} = pending.pop()!;
    if (expression) {
      if (node.type === "CallExpression") {
        if (node.callee.type !== "Super") calls.add(node);
      } else if (node.type === "TaggedTemplateExpression") calls.add(node);
      else if (node.type === "ConditionalExpression") {
        pending.push({node: node.consequent, expression: true}, {node: node.alternate, expression: true});
      } else if (node.type === "LogicalExpression") pending.push({node: node.right, expression: true});
      else if (node.type === "SequenceExpression" && node.expressions.length > 0)
        pending.push({node: node.expressions[node.expressions.length - 1]!, expression: true});
      continue;
    }
    switch (node.type) {
      case "BlockStatement": statements(node.body); break;
      case "ReturnStatement":
        if (node.argument !== undefined) pending.push({node: node.argument, expression: true});
        break;
      case "IfStatement":
        pending.push({node: node.consequent, expression: false});
        if (node.alternate !== undefined) pending.push({node: node.alternate, expression: false});
        break;
      case "WhileStatement": case "DoWhileStatement": case "ForInStatement": case "WithStatement":
        pending.push({node: node.body, expression: false});
        break;
      case "ForStatement":
        if (node.init?.type !== "VariableDeclaration" || node.init.disposal === undefined)
          pending.push({node: node.body, expression: false});
        break;
      case "SwitchStatement":
        // Workflow grammar also accepts switch-scoped resources. They must
        // finish after the returned call, including across case fallthrough.
        if (!node.cases.some(branch => branch.consequent.some(statement => statement.type === "VariableDeclaration" && statement.disposal !== undefined)))
          for (const branch of node.cases) statements(branch.consequent);
        break;
      case "TryStatement": {
        const last = node.finalizer ?? node.handler?.body;
        if (last !== undefined) pending.push({node: last, expression: false});
        break;
      }
    }
  }
  return calls;
}

export class TailCallHandoff {
  constructThis?: SandboxValue;
  construction?: SandboxValue;
  constructor(
    readonly callee: import("./values.js").SandboxClosure,
    readonly thisValue: import("./values.js").SandboxValue,
    readonly args: readonly import("./values.js").SandboxValue[],
    readonly node?: CallExpression | TaggedTemplateExpression,
    readonly sourceReference?: import("./async.js").AsyncEvaluationContext["sourceReference"]
  ) {}
}

export type InvocationResult = import("./values.js").SandboxValue | TailCallHandoff;

export function runCallTrampoline(
  initial: Pick<TailCallHandoff, "callee" | "thisValue" | "args" | "constructThis" | "construction" | "sourceReference">,
  step: (target: Pick<TailCallHandoff, "callee" | "thisValue" | "args" | "sourceReference">, hop: number, budget: Budget | undefined) => InvocationResult | Promise<InvocationResult>,
  budget?: Budget,
  onRetarget?: (next: TailCallHandoff) => void
): SandboxValue | Promise<SandboxValue> {
  let target = initial;
  let hop = 0;
  let constructThis = initial.constructThis;
  let construction = initial.construction;
  // Retain execution accounting, not the lexical scope of a discarded caller.
  // A public call without an explicit budget starts in its target's realm.
  let executionBudget = budget?.forExecution(budget);
  const invoke = () => {
    if (executionBudget === undefined || !activeFunctionRealmPrototypes.has(executionBudget.realm)) {
      const realm = getFunctionRealm(target.callee);
      const owner = realm === undefined ? undefined : intrinsicRealmContexts.get(realm)?.budget;
      executionBudget = owner?.forExecution(executionBudget ?? owner) ?? executionBudget;
    }
    return step(target, hop, executionBudget);
  };
  const finish = (result: SandboxValue) => {
    if (construction !== undefined) {
      const state = constructionStates.get(construction as object);
      if (state === undefined) throw new TypeError("Missing tail construction state.");
      return finishClassConstruction(state, (construction as {derived: boolean}).derived, result, budget ?? executionBudget);
    }
    return constructThis !== undefined && (typeof result !== "object" || result === null) ? constructThis : result;
  };
  const retarget = (next: TailCallHandoff) => {
    constructThis ??= next.constructThis;
    construction ??= next.construction;
    onRetarget?.(next);
    target = next.sourceReference === undefined && target.sourceReference !== undefined
      ? {...next, sourceReference: target.sourceReference} : next;
    hop++;
  };
  for (;;) {
    const result = invoke();
    // Native intrinsics must keep their synchronous return convention. Once
    // guest execution suspends, one loop owns all subsequent tail activations.
    if (result instanceof Promise) return (async () => {
      let value = await result;
      while (value instanceof TailCallHandoff) {
        retarget(value);
        value = await invoke();
      }
      return finish(value);
    })();
    if (!(result instanceof TailCallHandoff)) return finish(result);
    retarget(result);
  }
}
