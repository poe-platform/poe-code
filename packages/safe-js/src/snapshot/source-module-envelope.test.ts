import {assert, expect, it} from "vitest";
import {Budget} from "../interp/budget.js";
import {Scope} from "../interp/scope.js";
import {invokeBuiltinClosure} from "../interp/builtin-call.js";
import {isSandboxClosure} from "../interp/values.js";
import {SourceModuleGraph} from "../modules/source-graph.js";
import {createModuleEnvironment} from "../modules/registry.js";
import {hashSource} from "../parse/hash.js";
import {serializeSafeJSSnapshot} from "./dump-format.js";
import {restore as restoreDump} from "../restore.js";
import {serialize} from "./serialize.js";
import {restore} from "./restore.js";
import {validateDumpEnvelope} from "./validation.js";

it.each(["serialize", "dump"])("restores a %s checkpoint with a full ES module as its root source", async format => {
  const source = "export let count=1;export function step(){return ++count}";
  const budget = new Budget();
  const graph = new SourceModuleGraph({scope: new Scope(), budget,
    modules: createModuleEnvironment(undefined, {budget}), resolver: () => undefined});
  try {
    const namespace = await graph.evaluateSource({id: "entry", source});
    const wire = serialize({source, sourceType: "module", currentAstNodeId: 0,
      scopeChain: [{id: "module", bindings: {namespace}}], callStack: [], pendingPromises: [], moduleBindings: {}});
    if (format === "dump") {
      const portable = restoreDump(JSON.parse(serializeSafeJSSnapshot({version: 2, sourceType: "module",
        sourceHash: hashSource(source, undefined, true, "module"), bindings: {namespace}})), {source});
      wire.heap = portable.heap;
      wire.scopeChain[0]!.bindings = portable.bindings;
      expect(portable.sourceType).toBe("module");
      expect(() => validateDumpEnvelope(portable, {source})).not.toThrow();
      expect(() => restoreDump(portable, {source: source + ";export {count as alias}"})).toThrow("source changed");
    }
    expect(() => restore(wire, {source: source + ";export {count as alias}"})).toThrow("source changed");
    const restored = restore(JSON.parse(JSON.stringify(wire)), {source});
    const value = restored.currentScope.lookup("namespace").value;
    assert(value !== null && typeof value === "object");
    const step = Reflect.get(value, "step");
    assert(isSandboxClosure(step));
    expect(await invokeBuiltinClosure(step, [], restored.budget, undefined, undefined)).toBe(2);
    expect(Reflect.get(value, "count")).toBe(2);
  } finally {graph.close();}
});
