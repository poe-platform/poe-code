import {expect, it} from "vitest";
import {Budget} from "../interp/budget.js";
import {Scope} from "../interp/scope.js";
import {createModuleEnvironment} from "./registry.js";
import {SourceModuleGraph} from "./source-graph.js";
import {serialize, type RuntimeSnapshotValue} from "../snapshot/serialize.js";
import {restore} from "../snapshot/restore.js";

it.each([
  [11, "link element"], [11, "duplicate linking"], [11, "empty visit"], [11, "missing dependency"],
  [16, "empty names"], [16, "names element"], [16, "namespace index"], [16, "duplicate namespace"],
  [22, "resolution element"], [22, "duplicate resolution"], [22, "entered order"]
] as const)("rejects inconsistent saved module preparation after %i steps: %s", async (maxSteps, corruption) => {
  const source = {id: "entry", source: "export * from 'dep'"};
  const budget = new Budget({maxSteps});
  const graph = new SourceModuleGraph({budget, scope: new Scope(), modules: createModuleEnvironment(undefined, {budget}),
    resolver: id => ({id, source: id === "dep" ? "export * from 'leaf'" : "export const x=1"})});
  try {
    await expect(graph.evaluateSource(source)).rejects.toMatchObject({budget: "steps"});
    const snapshot = JSON.parse(JSON.stringify(serialize({source: source.source, sourceType: "module", currentAstNodeId: 0,
      scopeChain: [{id: "root", bindings: {graph: graph.snapshot() as unknown as RuntimeSnapshotValue}}],
      callStack: [], pendingPromises: [], moduleBindings: {}})));
    const saved = Object.values(snapshot.heap).find((node: any) => node.kind === "source-module-graph") as any;
    if (corruption === "empty visit") saved.linking[0][1] = {phase: "visit", pending: [], records: [], index: 0, element: 0};
    if (corruption === "missing dependency") saved.records.find((record: any) => record.id === "entry").dependencies = [];
    if (corruption === "link element") saved.linking[0][1].element = 9999;
    if (corruption === "duplicate linking") saved.linking.push(saved.linking[0]);
    if (corruption === "empty names") saved.namespaces[0][1].names.frames = [];
    if (corruption === "names element") saved.namespaces[0][1].names.frames[0].index = 9999;
    if (corruption === "namespace index") saved.namespaces[0][1].index = 9999;
    if (corruption === "duplicate namespace") saved.namespaces.push(saved.namespaces[0]);
    if (corruption === "resolution element") saved.resolutions[0][1].frames[0].index = 9999;
    if (corruption === "duplicate resolution") saved.resolutions.push(saved.resolutions[0]);
    if (corruption === "entered order") {
      delete saved.resolutions[0][1].frames[0].entered;
      saved.resolutions[0][1].frames[1].entered = true;
    }
    expect(() => restore(snapshot, {source: source.source})).toThrow();
  } finally {graph.close();}
});
