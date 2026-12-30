import {expect, it} from "vitest";
import {Budget} from "../interp/budget.js";
import {Scope} from "../interp/scope.js";
import {SourceModuleGraph, type SourceModuleGraphSnapshot} from "./source-graph.js";
import {createModuleEnvironment} from "./registry.js";
import {serialize, type RuntimeSnapshotValue} from "../snapshot/serialize.js";
import {restore} from "../snapshot/restore.js";

it.each([8, 9, 10])("retains unfinished import binding setup after %i linking steps", async maxSteps => {
  const source = {id: "entry", source: "import {x} from 'dep';export const result=x"};
  const budget = new Budget({maxSteps});
  const graph = new SourceModuleGraph({budget, scope: new Scope(),
    modules: createModuleEnvironment(undefined, {budget}),
    resolver: () => ({id: "dep", source: "export const x=1"})});
  try {
    await expect(graph.evaluateSource(source)).rejects.toMatchObject({budget: "steps"});
    const snapshot = graph.snapshot();
    expect(snapshot.records.every(record => record.linked)).toBe(true);
    const saved = JSON.stringify(serialize({source: source.source, sourceType: "module", currentAstNodeId: 0,
      scopeChain: [{id: "root", bindings: {graph: snapshot as unknown as RuntimeSnapshotValue}}],
      callStack: [], pendingPromises: [], moduleBindings: {}}));
    const resumedBudget = new Budget();
    const resumed = new SourceModuleGraph({budget: resumedBudget, scope: new Scope(),
      modules: createModuleEnvironment(undefined, {budget: resumedBudget}),
      resolver: () => {throw new Error("Repeated source resolution");}});
    try {
      const restored = restore(JSON.parse(saved), {source: source.source, budget: resumedBudget}).currentScope.lookup("graph");
      if (!restored.found) throw new Error("Missing module graph");
      resumed.restore(restored.value as unknown as SourceModuleGraphSnapshot);
      expect(await resumed.evaluateSource(source)).toMatchObject({result: 1});
    } finally {resumed.close();}
  } finally {graph.close();}
});


it.each([
  {entry: "import {x} from 'dep';export const result=x", dependency: "export const x=1", result: {result: 1}},
  {entry: "export {x} from 'dep'", dependency: "export {x} from 'leaf'", result: {x: 1}},
  {entry: "export * from 'dep'", dependency: "export * from 'leaf'", result: {x: 1}}
])("advances linking through one-step JSON restores: $entry", async ({entry, dependency, result}) => {
  const source = {id: "entry", source: entry};
  const resolver = (id: string) => ({id, source: id === "dep" ? dependency : "export const x=1"});
  const initialBudget = new Budget({maxSteps: 8});
  let graph = new SourceModuleGraph({budget: initialBudget, scope: new Scope(),
    modules: createModuleEnvironment(undefined, {budget: initialBudget}), resolver});
  try {
    await expect(graph.evaluateSource(source)).rejects.toMatchObject({budget: "steps"});
    const prepared = graph.snapshot();
    expect(prepared.linking).toBeDefined();
    let saved = JSON.stringify(serialize({source: entry, sourceType: "module", currentAstNodeId: 0,
      scopeChain: [{id: "root", bindings: {graph: prepared as unknown as RuntimeSnapshotValue}}],
      callStack: [], pendingPromises: [], moduleBindings: {}}));
    let linked = false;
    for (let slice = 0; slice < 100; slice++) {
      graph.close();
      const budget = new Budget({maxSteps: 1});
      graph = new SourceModuleGraph({budget, scope: new Scope(),
        modules: createModuleEnvironment(undefined, {budget}),
        resolver: () => {throw new Error("Repeated source resolution");}});
      const value = restore(JSON.parse(saved), {source: entry, budget}).currentScope.lookup("graph");
      if (!value.found) throw new Error("Missing module graph");
      graph.restore(value.value as unknown as SourceModuleGraphSnapshot);
      try {await graph.evaluateSource(source, () => {throw "linked";});}
      catch (error) {if (error !== "linked") expect(error).toMatchObject({budget: "steps"});}
      const snapshot = graph.snapshot();
      saved = JSON.stringify(serialize({source: entry, sourceType: "module", currentAstNodeId: 0,
        scopeChain: [{id: "root", bindings: {graph: snapshot as unknown as RuntimeSnapshotValue}}],
        callStack: [], pendingPromises: [], moduleBindings: {}}));
      if (snapshot.linking === undefined && snapshot.records.every(record => record.namespace !== undefined)) {
        linked = true;
        break;
      }
    }
    expect(linked).toBe(true);
    graph.close();
    const budget = new Budget();
    graph = new SourceModuleGraph({budget, scope: new Scope(), modules: createModuleEnvironment(undefined, {budget}), resolver});
    const value = restore(JSON.parse(saved), {source: entry, budget}).currentScope.lookup("graph");
    if (!value.found) throw new Error("Missing module graph");
    graph.restore(value.value as unknown as SourceModuleGraphSnapshot);
    expect(await graph.evaluateSource(source)).toMatchObject(result);
  } finally {graph.close();}
});
