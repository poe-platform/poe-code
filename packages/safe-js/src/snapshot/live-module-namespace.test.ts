import {assert, expect, it} from "vitest";
import {Budget} from "../interp/budget.js";
import {Scope} from "../interp/scope.js";
import {invokeBuiltinClosure} from "../interp/builtin-call.js";
import {createModuleNamespace, moduleNamespaceBindings} from "../interp/module-namespace.js";
import {isSandboxClosure, measureSandboxData} from "../interp/values.js";
import {SourceModuleGraph} from "../modules/source-graph.js";
import {createModuleEnvironment} from "../modules/registry.js";
import {hashSource} from "../parse/hash.js";
import {serializeSafeJSSnapshot} from "./dump-format.js";
import {restore as restoreDump} from "../restore.js";
import {serialize} from "./serialize.js";
import {restore} from "./restore.js";

it.each(["serialize", "dump"])("keeps namespace export cells live through repeated %s checkpoints", async format => {
  const source = "return 0";
  const budget = new Budget();
  const graph = new SourceModuleGraph({scope: new Scope(), budget,
    modules: createModuleEnvironment(undefined, {budget}),
    resolver: name => ({id: name, source: 'export let count=1;export {count as alias};export function step(){return ++count}'})});
  try {
    let namespace = await graph.evaluateSource({id: "entry", source: 'export * from "counter";export * as other from "counter"'});
    for (let cycle = 0; cycle < 3; cycle++) {
      const wire = serialize({source, currentAstNodeId: 1, scopeChain: [{id: "module", bindings: {namespace}}],
        callStack: [], pendingPromises: [], moduleBindings: {}});
      if (format === "dump") {
        const portable = restoreDump(JSON.parse(serializeSafeJSSnapshot({version: 2, sourceHash: hashSource(source), bindings: {namespace}})), {source});
        wire.heap = portable.heap;
        wire.scopeChain[0]!.bindings = portable.bindings;
      }
      const restored = restore(JSON.parse(JSON.stringify(wire)), {source});
      const value = restored.currentScope.lookup("namespace").value;
      assert(value !== null && typeof value === "object" && "count" in value && "step" in value);
      namespace = value;
      assert(isSandboxClosure(namespace.step));
      expect(namespace.count).toBe(cycle + 1);
      expect(await invokeBuiltinClosure(namespace.step, [], restored.budget, undefined, undefined)).toBe(cycle + 2);
      expect(namespace.count).toBe(cycle + 2);
      expect(namespace.alias).toBe(namespace.count);
      expect(namespace.other).toHaveProperty("count", namespace.count);
      expect(Object.getOwnPropertyDescriptor(namespace, "count")).toMatchObject({value: namespace.count, writable: true, configurable: false, enumerable: true});
      expect(Reflect.set(namespace, "count", 99)).toBe(false);
      expect(Object.getPrototypeOf(namespace)).toBeNull();
      expect(Object.isExtensible(namespace)).toBe(false);
    }
  } finally {graph.close();}
});

it.each(["serialize", "dump"])("preserves uninitialized namespace cells through %s", format => {
  const source = "return 0";
  const scope = new Scope();
  scope.predeclare("value", "let");
  const namespace = createModuleNamespace({value: undefined}, key => scope.lookup(key).value, () => scope.retainedDataRoots());
  moduleNamespaceBindings.set(namespace, new Map([["value", {scope, name: "value"}]]));
  expect(() => namespace.value).toThrow(ReferenceError);
  const wire = serialize({source, currentAstNodeId: 1, scopeChain: [{id: "module", bindings: {namespace}}],
    callStack: [], pendingPromises: [], moduleBindings: {}});
  if (format === "dump") {
    const portable = restoreDump(JSON.parse(serializeSafeJSSnapshot({version: 2, sourceHash: hashSource(source), bindings: {namespace}})), {source});
    wire.heap = portable.heap;
    wire.scopeChain[0]!.bindings = portable.bindings;
  }
  const restored = restore(wire, {source});
  const value = restored.currentScope.lookup("namespace").value;
  assert(value !== null && typeof value === "object");
  expect(() => Reflect.get(value, "value")).toThrow(ReferenceError);
  expect(() => Object.getOwnPropertyDescriptor(value, "value")).toThrow(ReferenceError);
  const target = moduleNamespaceBindings.get(value)!.get("value")!;
  target.scope.declare(target.name, "let", 42);
  expect(Reflect.get(value, "value")).toBe(42);
});

it("preserves cyclic namespace identity", async () => {
  const source = "return 0";
  const moduleSource = 'import * as self from "entry";export {self};export let count=1;export function step(){return ++count}';
  const budget = new Budget();
  const graph = new SourceModuleGraph({scope: new Scope(), budget,
    modules: createModuleEnvironment(undefined, {budget}), resolver: () => ({id: "entry", source: moduleSource})});
  try {
    const namespace = await graph.evaluateSource({id: "entry", source: moduleSource});
    const wire = serialize({source, currentAstNodeId: 1, scopeChain: [{id: "module", bindings: {namespace}}],
      callStack: [], pendingPromises: [], moduleBindings: {}});
    const restored = restore(wire, {source});
    const value = restored.currentScope.lookup("namespace").value;
    assert(value !== null && typeof value === "object");
    expect(Reflect.get(value, "self")).toBe(value);
    const step = Reflect.get(value, "step");
    assert(isSandboxClosure(step));
    expect(await invokeBuiltinClosure(step, [], restored.budget, undefined, undefined)).toBe(2);
    expect(Reflect.get(value, "count")).toBe(2);
  } finally {graph.close();}
});

it("accounts for live re-exported cells before and after restore", async () => {
  const source = "return 0";
  const budget = new Budget();
  const graph = new SourceModuleGraph({scope: new Scope(), budget,
    modules: createModuleEnvironment(undefined, {budget}),
    resolver: () => ({id: "data", source: 'export let value="x".repeat(2000);export function grow(){value="y".repeat(4000)}'})});
  try {
    const namespace = await graph.evaluateSource({id: "entry", source: 'export * from "data"'});
    expect(measureSandboxData([namespace])).toBeGreaterThan(2000);
    const wire = serialize({source, currentAstNodeId: 1, scopeChain: [{id: "module", bindings: {namespace}}],
      callStack: [], pendingPromises: [], moduleBindings: {}});
    const restored = restore(wire, {source});
    const value = restored.currentScope.lookup("namespace").value;
    assert(value !== null && typeof value === "object");
    const before = measureSandboxData([value]);
    expect(before).toBeGreaterThan(2000);
    const grow = Reflect.get(value, "grow");
    assert(isSandboxClosure(grow));
    await invokeBuiltinClosure(grow, [], restored.budget, undefined, undefined);
    expect(measureSandboxData([value]) - before).toBe(2000);
  } finally {graph.close();}
});
