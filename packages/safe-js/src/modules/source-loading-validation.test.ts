import {expect, it} from "vitest";
import {Budget} from "../interp/budget.js";
import {Scope} from "../interp/scope.js";
import {createModuleEnvironment} from "./registry.js";
import {SourceModuleGraph, type SourceModuleGraphSnapshot} from "./source-graph.js";
import {serialize, type RuntimeSnapshotValue} from "../snapshot/serialize.js";
import {restore} from "../snapshot/restore.js";

it.each([[1, "index"], [1, "consumed edge"], [2, "unknown edge"]] as const)(
  "rejects inconsistent loading progress after %i steps: %s", async (maxSteps, corruption) => {
  const source = {id: "entry", source: "import 'dep'"};
  const budget = new Budget({maxSteps});
  const graph = new SourceModuleGraph({budget, scope: new Scope(), modules: createModuleEnvironment(undefined, {budget}),
    resolver: id => ({id, source: "export const x=1"})});
  try {
    await expect(graph.evaluateSource(source)).rejects.toMatchObject({budget: "steps"});
    const saved = JSON.parse(JSON.stringify(serialize({source: source.source, sourceType: "module", currentAstNodeId: 0,
      scopeChain: [{id: "root", bindings: {graph: graph.snapshot() as unknown as RuntimeSnapshotValue}}],
      callStack: [], pendingPromises: [], moduleBindings: {}})));
    const state = Object.values(saved.heap).find((node: any) => node.kind === "source-module-graph") as any;
    const loading = state.loading[0][1];
    if (corruption === "index") loading.records[0].index = 9999;
    if (corruption === "consumed edge") loading.records[0].index = 1;
    if (corruption === "unknown edge") loading.waiting[0].key = '["absent",[]]';
    expect(() => restore(saved, {source: source.source})).toThrow();
  } finally {graph.close();}
});

it.each(["nesting", "quoted", "entries"])("rejects a JSON admission cursor inconsistent with its source: %s", async corruption => {
  const text = '[1,2]', source = {id: "entry", source: "import data from 'dep' with {type:'json'}"};
  const budget = new Budget({maxSteps: text.length + 3});
  const graph = new SourceModuleGraph({budget, scope: new Scope(), modules: createModuleEnvironment(undefined, {budget}),
    resolver: id => ({id, type: "json", source: text})});
  try {
    const resume = budget.suspendStepCounting();
    try {graph.register(source);} finally {resume();}
    await expect(graph.evaluateSource(source)).rejects.toMatchObject({budget: "steps"});
    const saved = JSON.parse(JSON.stringify(serialize({source: source.source, sourceType: "module", currentAstNodeId: 0,
      scopeChain: [{id: "root", bindings: {graph: graph.snapshot() as unknown as RuntimeSnapshotValue}}],
      callStack: [], pendingPromises: [], moduleBindings: {}})));
    const state = Object.values(saved.heap).find((node: any) => node.kind === "source-module-graph") as any;
    const cursor = state.preparing[0].json;
    expect(cursor.index).toBe(1);
    if (corruption === "nesting") cursor.frames = [];
    if (corruption === "quoted") cursor.quoted = true;
    if (corruption === "entries") cursor.frames[0].entries = 2;
    expect(() => restore(saved, {source: source.source})).toThrow();
  } finally {graph.close();}
});

it.each(["depth", "entries"])("checks JSON copy limits even when admission has completed: %s", async kind => {
  const text = kind === "depth" ? "[".repeat(50) + "1" + "]".repeat(50) : '{"a":1,"b":2}';
  const source = {id: "entry", source: "import data from 'dep' with {type:'json'};export {data}"};
  const budget = new Budget({maxSteps: 3});
  const graph = new SourceModuleGraph({budget, scope: new Scope(), modules: createModuleEnvironment(undefined, {budget}),
    resolver: id => ({id, type: "json", source: text})});
  try {
    const resume = budget.suspendStepCounting();
    try {graph.register(source);} finally {resume();}
    await expect(graph.evaluateSource(source)).rejects.toMatchObject({budget: "steps"});
    const saved = JSON.parse(JSON.stringify(serialize({source: source.source, sourceType: "module", currentAstNodeId: 0,
      scopeChain: [{id: "root", bindings: {graph: graph.snapshot() as unknown as RuntimeSnapshotValue}}],
      callStack: [], pendingPromises: [], moduleBindings: {}})));
    const state = Object.values(saved.heap).find((node: any) => node.kind === "source-module-graph") as any;
    state.preparing[0].json = {charged: text.length, index: text.length, quoted: false, escaped: false, frames: []};
    const restoredBudget = new Budget(kind === "depth" ? {maxCallDepth: 10} : {arrayLength: 1});
    const restored = new SourceModuleGraph({budget: restoredBudget, scope: new Scope(),
      modules: createModuleEnvironment(undefined, {budget: restoredBudget}), resolver: () => {throw new Error("Repeated resolver");}});
    try {
      const value = restore(saved, {source: source.source}).currentScope.lookup("graph");
      if (!value.found) throw new Error("Missing graph");
      restored.restore(value.value as unknown as SourceModuleGraphSnapshot);
      await expect(restored.evaluateSource(source)).rejects.toMatchObject({budget: kind === "depth" ? "callDepth" : "arrayLength"});
    } finally {restored.close();}
  } finally {graph.close();}
});
