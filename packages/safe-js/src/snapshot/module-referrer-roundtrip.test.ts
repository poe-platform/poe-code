import {assert, expect, it} from "vitest";
import {Budget} from "../interp/budget.js";
import {Scope} from "../interp/scope.js";
import {getClosureOrigin} from "../interp/closure-origin.js";
import {invokeBuiltinClosure} from "../interp/builtin-call.js";
import {createModuleNamespace} from "../interp/module-namespace.js";
import {isSandboxClosure, isSandboxPromise} from "../interp/values.js";
import {SourceModuleGraph} from "../modules/source-graph.js";
import {attachSourceLoader, createModuleEnvironment} from "../modules/registry.js";
import {hashSource} from "../parse/hash.js";
import {serializeSafeJSSnapshot} from "./dump-format.js";
import {restore as restoreDump} from "../restore.js";
import {serialize} from "./serialize.js";
import {restore} from "./restore.js";

it.each(["serialize", "dump"])("preserves defining module referrers through repeated %s checkpoints", async format => {
  const source = "return 0";
  const budget = new Budget();
  const modules = {host: {}};
  const graph = new SourceModuleGraph({scope: new Scope(), budget,
    modules: createModuleEnvironment(modules, {budget}), resolver: () => undefined});
  try {
    const namespace = await graph.evaluateSource({id: "pkg/entry.js", source:
      'export function load(){return import("./child.js")}' });
    let load = namespace.load;
    for (let cycle = 0; cycle < 3; cycle++) {
      const wire = serialize({source, currentAstNodeId: 1, scopeChain: [{id: "root", bindings: {load}}],
        callStack: [], pendingPromises: [], moduleBindings: {}});
      if (format === "dump") {
        const portable = restoreDump(JSON.parse(serializeSafeJSSnapshot({version: 2, sourceHash: hashSource(source), bindings: {load}})), {source});
        wire.heap = portable.heap;
        wire.scopeChain[0]!.bindings = portable.bindings;
      }
      const restored = restore(JSON.parse(JSON.stringify(wire)), {source, modules});
      load = restored.currentScope.lookup("load").value;
      assert(isSandboxClosure(load));
      const scope = getClosureOrigin(load)!.scope;
      const environment = scope.lookupModuleEnvironment();
      assert(environment !== undefined);
      const requests: string[][] = [];
      attachSourceLoader(environment, async (specifier, referrer) => {
        requests.push([specifier, referrer]);
        return createModuleNamespace({value: 42});
      });
      const result = await invokeBuiltinClosure(load, [], restored.budget, undefined, undefined);
      assert(isSandboxPromise(result));
      expect(await result.promise).toHaveProperty("value", 42);
      expect(requests).toEqual([["./child.js", "pkg/entry.js"]]);
    }
  } finally {graph.close();}
});
