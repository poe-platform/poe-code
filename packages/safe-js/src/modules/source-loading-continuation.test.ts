import {expect, it, vi} from "vitest";
import {Budget} from "../interp/budget.js";
import {Scope} from "../interp/scope.js";
import {createModuleEnvironment} from "./registry.js";
import {SourceModuleGraph, type SourceModuleGraphSnapshot} from "./source-graph.js";
import {serialize, type RuntimeSnapshotValue} from "../snapshot/serialize.js";
import {restore} from "../snapshot/restore.js";

it.each([{maxSteps: 1, json: false, cycle: false}, {maxSteps: 2, json: false, cycle: false}, {maxSteps: 3, json: false, cycle: false}, {maxSteps: 1, json: true, cycle: false}, {maxSteps: 1, json: false, cycle: true}])(
  "retains source loading and compilation through $maxSteps-step JSON slices (JSON module: $json, cycle: $cycle)", async ({maxSteps, json, cycle}) => {
  const source = {id: "entry", source: json ? "import data from 'dep' with {type:'json'};export const result=data.x" : "import {x} from 'dep';export const result=x"};
  const resolutions: string[] = [];
  let saved: string | undefined, fork: string | undefined, prepared = false;
  for (let slice = 0; slice < 250; slice++) {
    const budget = new Budget({maxSteps}), lease = budget.acquireCompileOwner(true);
    const graph = new SourceModuleGraph({budget, compileOwner: lease.owner, scope: new Scope(),
      modules: createModuleEnvironment(undefined, {budget}),
      resolver: id => {resolutions.push(id); return id === "entry" ? source
        : json ? {id, type: "json", source: '{"x":"a"}'} : {id, source: (cycle ? "import 'entry';" : "") + "export const x=/a/.source"};}});
    try {
      if (saved !== undefined) {
        const value = restore(JSON.parse(saved), {source: source.source, budget}, lease.owner).currentScope.lookup("graph");
        if (!value.found) throw new Error("Missing module graph");
        graph.restore(value.value as unknown as SourceModuleGraphSnapshot);
      }
      try {await graph.evaluateSource(source, () => {throw "prepared";});}
      catch (error) {
        if (error === "prepared") prepared = true;
        else expect(error).toMatchObject({budget: "steps"});
      }
      const state = graph.snapshot();
      const next = JSON.stringify(serialize({source: source.source, sourceType: "module", currentAstNodeId: 0,
        scopeChain: [{id: "root", bindings: {graph: state as unknown as RuntimeSnapshotValue}}],
        callStack: [], pendingPromises: [], moduleBindings: {}}));
      expect(next, "Each preparation slice must advance").not.toBe(saved);
      saved = next;
      if (state.preparing?.some(progress => progress.source.id === "dep")) fork = next;
      if (prepared) break;
    } finally {graph.close(); lease.release();}
  }
  expect(prepared).toBe(true);
  expect(fork).toBeDefined();
  expect(resolutions).toEqual(cycle ? ["dep", "entry"] : ["dep"]);
  for (const checkpoint of [fork!, fork!, saved!]) {
    const budget = new Budget(), pendingResolutions: string[] = [];
    const graph = new SourceModuleGraph({budget, scope: new Scope(), modules: createModuleEnvironment(undefined, {budget}),
      resolver: id => {
        pendingResolutions.push(id);
        if (cycle && id === "entry") return source;
        throw new Error("Repeated completed source resolution");
      }});
    try {
      const value = restore(JSON.parse(checkpoint), {source: source.source, budget}).currentScope.lookup("graph");
      if (!value.found) throw new Error("Missing module graph");
      graph.restore(value.value as unknown as SourceModuleGraphSnapshot);
      expect(await graph.evaluateSource(source)).toMatchObject({result: "a"});
      expect(pendingResolutions).toEqual(cycle && checkpoint === fork ? ["entry"] : []);
    } finally {graph.close();}
  }

});

it.each([false, true])("discards an entry compiler after a permanent syntax error (JSON: %s)", async json => {
  const budget = new Budget(), graph = new SourceModuleGraph({budget, scope: new Scope(),
    modules: createModuleEnvironment(undefined, {budget}), resolver: () => undefined});
  try {
    const source = {id: "bad", source: json ? '{"x":}' : "export const =", ...(json ? {type: "json" as const} : {})};
    await expect(graph.evaluateSource(source)).rejects.toThrow(SyntaxError);
    expect(graph["preparing"].size).toBe(0);
    await expect(graph.evaluateSource({id: "good", source: "export const x=1"})).resolves.toMatchObject({x: 1});
  } finally {graph.close();}
});

it("restores pending resolution without repeating its completed sibling", async () => {
  const source = {id: "entry", source: "import 'ready';import {x} from 'pending';export {x}"};
  let release!: () => void;
  const gate = new Promise<void>(resolve => {release = resolve;});
  const budget = new Budget(), graph = new SourceModuleGraph({budget, scope: new Scope(),
    modules: createModuleEnvironment(undefined, {budget}), resolver: async id => {
      if (id === "pending") await gate;
      return {id, source: "export const x=1"};
    }});
  const execution = graph.evaluateSource(source);
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    const saved = JSON.stringify(serialize({source: source.source, sourceType: "module", currentAstNodeId: 0,
      scopeChain: [{id: "root", bindings: {graph: graph.snapshot() as unknown as RuntimeSnapshotValue}}],
      callStack: [], pendingPromises: [], moduleBindings: {}}));
    for (let fork = 0; fork < 2; fork++) {
      const budget = new Budget(), calls: string[] = [];
      const restored = new SourceModuleGraph({budget, scope: new Scope(), modules: createModuleEnvironment(undefined, {budget}),
        resolver: id => {calls.push(id); return {id, source: "export const x=2"};}});
      try {
        const value = restore(JSON.parse(saved), {source: source.source, budget}).currentScope.lookup("graph");
        if (!value.found) throw new Error("Missing module graph");
        restored.restore(value.value as unknown as SourceModuleGraphSnapshot);
        expect(await restored.evaluateSource(source)).toMatchObject({x: 2});
        expect(calls).toEqual(["pending"]);
        expect(restored.snapshot().loading).toBeUndefined();
      } finally {restored.close();}
    }
  } finally {release(); await execution; graph.close();}
});


it("preserves the first compiler when another alias changes the canonical source", async () => {
  const budget = new Budget({maxSteps: 4}), lease = budget.acquireCompileOwner();
  const source = {id: "entry", source: "import 'a';import 'b'"};
  const first = "export const x=1";
  const graph = new SourceModuleGraph({budget, compileOwner: lease.owner, scope: new Scope(),
    modules: createModuleEnvironment(undefined, {budget}),
    resolver: alias => ({id: "shared", source: alias === "a" ? first : "export const x=2"})});
  try {
    const resume = budget.suspendStepCounting();
    try {graph.register(source);} finally {resume();}
    await expect(graph.evaluateSource(source)).rejects.toMatchObject({budget: "steps"});
    expect(graph.snapshot().preparing).toMatchObject([{source: {id: "shared", source: first}, compilation: {index: 1}}]);
  } finally {graph.close(); lease.release();}
});

it("retains only source-module fields from a resolver result during compilation", async () => {
  const budget = new Budget({maxSteps: 4}), lease = budget.acquireCompileOwner();
  const source = {id: "entry", source: "import 'dep'"};
  const graph = new SourceModuleGraph({budget, compileOwner: lease.owner, scope: new Scope(),
    modules: createModuleEnvironment(undefined, {budget}),
    resolver: id => ({id, source: "export const x=1", annotation: "host metadata"})});
  try {
    const resume = budget.suspendStepCounting();
    try {graph.register(source);} finally {resume();}
    await expect(graph.evaluateSource(source)).rejects.toMatchObject({budget: "steps"});
    const saved = JSON.parse(JSON.stringify(serialize({source: source.source, sourceType: "module", currentAstNodeId: 0,
      scopeChain: [{id: "root", bindings: {graph: graph.snapshot() as unknown as RuntimeSnapshotValue}}],
      callStack: [], pendingPromises: [], moduleBindings: {}})));
    expect(() => restore(saved, {source: source.source, budget}, lease.owner)).not.toThrow();
  } finally {graph.close(); lease.release();}
});

it("retains a queued canonical-source conflict until its registration resumes", async () => {
  const budget = new Budget({maxSteps: 43}), lease = budget.acquireCompileOwner();
  const source = {id: "entry", source: "import 'a';import 'b';import 'c'"};
  const graph = new SourceModuleGraph({budget, compileOwner: lease.owner, serializePreparation: true, scope: new Scope(),
    modules: createModuleEnvironment(undefined, {budget}), resolver: id => id === "b"
      ? {id: "slow", source: "export const y=1234567890"}
      : {id: "shared", source: id === "a" ? "export const x=1" : "export const x=2"}});
  let checkpoint: SourceModuleGraphSnapshot | undefined;
  const visit = budget.visitNode.bind(budget);
  const spy = vi.spyOn(budget, "visitNode").mockImplementation(units => {
    try {visit(units);} catch (error) {checkpoint ??= graph.snapshot(); throw error;}
  });
  try {
    const resume = budget.suspendStepCounting();
    try {graph.register(source);} finally {resume();}
    await expect(graph.evaluateSource(source)).rejects.toMatchObject({budget: "steps"});
    const state = checkpoint!;
    expect(state.records.some(record => record.id === "shared")).toBe(true);
    expect(state.requests.some(([, result]) => "source" in result && result.source.source === "export const x=2"), JSON.stringify(state.requests)).toBe(true);
    const saved = JSON.parse(JSON.stringify(serialize({source: source.source, sourceType: "module", currentAstNodeId: 0,
      scopeChain: [{id: "root", bindings: {graph: state as unknown as RuntimeSnapshotValue}}],
      callStack: [], pendingPromises: [], moduleBindings: {}})));
    const restoredBudget = new Budget(), restored = new SourceModuleGraph({budget: restoredBudget, scope: new Scope(),
      modules: createModuleEnvironment(undefined, {budget: restoredBudget}), resolver: () => {throw new Error("Repeated resolver");}});
    try {
      const value = restore(saved, {source: source.source, budget: restoredBudget}).currentScope.lookup("graph");
      if (!value.found) throw new Error("Missing graph");
      restored.restore(value.value as unknown as SourceModuleGraphSnapshot);
      await expect(restored.evaluateSource(source)).rejects.toThrow("Source identity 'shared' changed within the graph.");
    } finally {restored.close();}
  } finally {spy.mockRestore(); graph.close(); lease.release();}
});
