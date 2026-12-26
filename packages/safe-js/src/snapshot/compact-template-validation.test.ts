import {expect, it} from "vitest";
import {Budget} from "../interp/budget.js";
import {Scope} from "../interp/scope.js";
import {SourceModuleGraph} from "../modules/source-graph.js";
import {createModuleEnvironment} from "../modules/registry.js";
import {createSourceModule} from "../parse/dynamic-source.js";
import {compactAstStatistics} from "../parse/compact-module-ast.js";
import {serialize} from "./serialize.js";
import {validateTemplateObjects} from "./template-validation.js";

it.each([false, true])("validates module templates without expanding cold function bodies (template=%s)", async template => {
  const text = `export function cold(){return [${Array.from({length: 1000}, (_, i) => `{value:${i}}`).join(",")}]}\n` +
    (template ? 'function tag(s){return s}export const saved=tag`site`' : 'export const saved=cold');
  const budget = new Budget();
  const graph = new SourceModuleGraph({scope: new Scope(), budget, resolver: () => undefined,
    modules: createModuleEnvironment(undefined, {budget})});
  try {
    const namespace = await graph.evaluateSource({id: "entry", source: text});
    const wire = serialize({source: "return 0", currentAstNodeId: 1, scopeChain: [{id: "module", bindings: {saved: namespace.saved}}],
      callStack: [], pendingPromises: [], moduleBindings: {}});
    const sourceId = Object.entries(wire.heap!).find(([, node]) => node.kind === "guest-source")![0];
    const parsed = createSourceModule(text);
    expect(compactAstStatistics(parsed.module)!.materializedRecords).toBeLessThan(50);
    validateTemplateObjects(wire.heap!, [], new Map([[Number(sourceId), parsed.source]]));
    expect(compactAstStatistics(parsed.module)!.materializedRecords).toBeLessThan(50);
  } finally {graph.close();}
});
