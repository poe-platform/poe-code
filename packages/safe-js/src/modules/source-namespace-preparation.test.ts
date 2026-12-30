import {expect, it} from "vitest";
import {Budget} from "../interp/budget.js";
import {Scope} from "../interp/scope.js";
import {createModuleEnvironment} from "./registry.js";
import {SourceModuleGraph, type SourceModuleGraphSnapshot} from "./source-graph.js";
import {serialize, type RuntimeSnapshotValue} from "../snapshot/serialize.js";
import {restore} from "../snapshot/restore.js";

it.each([
  ...[4, 5, 6].map(maxSteps => ({maxSteps, cycle: false})),
  ...[5, 6, 7, 8, 9].map(maxSteps => ({maxSteps, cycle: true}))
])("does not publish an unfinished namespace after $maxSteps linking steps (cycle: $cycle)", async ({maxSteps, cycle}) => {
  // No compile owner: only module registration and linking consume these steps.
  const budget = new Budget({maxSteps});
  const source = {id: "entry", source: (cycle ? "export * as self from 'entry';" : "") + "export const x=1"};
  const graph = new SourceModuleGraph({budget, scope: new Scope(),
    modules: createModuleEnvironment(undefined, {budget}), resolver: () => source});
  const resolve = () => source;
  try {
    if (cycle) graph.register(source);
    await expect(graph.evaluateSource(source)).rejects.toMatchObject({budget: "steps"});
    const snapshot = JSON.stringify(serialize({source: source.source, sourceType: "module", currentAstNodeId: 0,
      scopeChain: [{id: "root", bindings: {graph: graph.snapshot() as unknown as RuntimeSnapshotValue}}],
      callStack: [], pendingPromises: [], moduleBindings: {}}));
    const resumedBudget = new Budget();
    const resumed = new SourceModuleGraph({budget: resumedBudget, scope: new Scope(),
      modules: createModuleEnvironment(undefined, {budget: resumedBudget}), resolver: resolve});
    try {
      const value = restore(JSON.parse(snapshot), {source: source.source, budget: resumedBudget}).currentScope.lookup("graph");
      if (!value.found) throw new Error("Missing module graph");
      resumed.restore(value.value as unknown as SourceModuleGraphSnapshot);
      const namespace = await resumed.evaluateSource(source);
      expect(namespace).toMatchObject({x: 1});
      if (cycle) expect(namespace.self).toBe(namespace);
    } finally {resumed.close();}
  } finally {graph.close();}
});
