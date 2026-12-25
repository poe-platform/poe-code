import {assert, expect, it} from "vitest";
import {Budget} from "../interp/budget.js";
import {Scope} from "../interp/scope.js";
import {interpret} from "../interp/interpreter.js";
import {getClosureOrigin} from "../interp/closure-origin.js";
import {invokeBuiltinClosure} from "../interp/builtin-call.js";
import {createModuleNamespace} from "../interp/module-namespace.js";
import {isSandboxClosure, isSandboxPromise} from "../interp/values.js";
import {attachSourceLoader, createModuleEnvironment} from "../modules/registry.js";
import {parseExecutableModule} from "../parse/parser.js";
import {createExecutionRoot} from "../parse/execution-root.js";
import {hashSource} from "../parse/hash.js";
import {serializeSafeJSSnapshot} from "./dump-format.js";
import {restore as restoreDump} from "../restore.js";
import {serialize} from "./serialize.js";
import {restore} from "./restore.js";

it.each([
  'return () => import("./child.js")',
  'return async () => import("./child.js")',
  'return await (async () => { const g=(async function*(){yield 1;return import("./child.js")})();await g.next();return async () => (await g.next()).value })()',
  'return (() => { const g=(function*(){yield 1;return import("./child.js")})();g.next();return () => g.next().value })()',
  'return (() => { const C=class {value=import("./child.js")};return () => new C().value })()'
])("keeps distinct source referrers for values sharing a scope: %s", async source => {
  const budget = new Budget();
  const modules = {host: {}};
  const scope = new Scope();
  scope.moduleEnvironment = createModuleEnvironment(modules, {budget});
  const node = createExecutionRoot(parseExecutableModule(source));
  const first = await interpret(node, {scope, useScopeDirectly: true, budget, sourceReference: {referrer: "one/entry.js"}});
  const second = await interpret(node, {scope, useScopeDirectly: true, budget, sourceReference: {referrer: "two/entry.js"}});
  assert(first.ok && second.ok);
  for (const format of ["serialize", "dump"]) {
    let bindings = {first: first.returnValue, second: second.returnValue};
    let restored!: ReturnType<typeof restore>;
    for (let cycle=0;cycle<3;cycle++) {
      const wire = serialize({source, currentAstNodeId: 1, scopeChain: [{id: "root", bindings}],
        callStack: [], pendingPromises: [], moduleBindings: {}});
      if (format === "dump") {
        const portable = restoreDump(JSON.parse(serializeSafeJSSnapshot({version: 2, sourceHash: hashSource(source), bindings})), {source});
        wire.heap = portable.heap;
        wire.scopeChain[0]!.bindings = portable.bindings;
      }
      restored = restore(JSON.parse(JSON.stringify(wire)), {source, modules});
      bindings = {first: restored.currentScope.lookup("first").value, second: restored.currentScope.lookup("second").value};
    }
    for (const [name, referrer] of [["first", "one/entry.js"], ["second", "two/entry.js"]] as const) {
      const closure = bindings[name];
      assert(isSandboxClosure(closure));
      const environment = getClosureOrigin(closure)!.scope.lookupModuleEnvironment();
      assert(environment !== undefined);
      const requests: string[][] = [];
      attachSourceLoader(environment, async (specifier, actual) => {
        requests.push([specifier, actual]);
        return createModuleNamespace({value: 42});
      });
      const result = await invokeBuiltinClosure(closure, [], restored.budget, undefined, undefined);
      assert(isSandboxPromise(result));
      expect(await result.promise).toHaveProperty("value", 42);
      expect(requests).toEqual([["./child.js", referrer]]);
    }
  }
});

it("preserves shared source-reference identity for retained-data accounting", async () => {
  const source = "return [() => 1, () => 2]";
  const original = await interpret(createExecutionRoot(parseExecutableModule(source)), {
    sourceReference: Object.freeze({referrer: "path/entry.js"})
  });
  assert(original.ok);
  const wire = serialize({source, currentAstNodeId: 1, scopeChain: [{id: "root", bindings: {values: original.returnValue}}],
    callStack: [], pendingPromises: [], moduleBindings: {}});
  const restored = restore(JSON.parse(JSON.stringify(wire)), {source});
  const values = restored.currentScope.lookup("values").value;
  assert(Array.isArray(values) && isSandboxClosure(values[0]) && isSandboxClosure(values[1]));
  const reference = getClosureOrigin(values[0])!.sourceReference;
  expect(reference).toEqual({referrer: "path/entry.js"});
  expect(getClosureOrigin(values[1])!.sourceReference).toBe(reference);
  expect(Object.isFrozen(reference)).toBe(true);
});
