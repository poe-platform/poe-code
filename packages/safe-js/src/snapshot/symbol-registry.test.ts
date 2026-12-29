import { assert, expect, it, vi } from "vitest";
import { run } from "../run.js";
import { Budget } from "../interp/budget.js";
import { invokeBuiltinClosure } from "../interp/builtin-call.js";
import { isSandboxClosure } from "../interp/values.js";
import { serialize, type RuntimeSnapshotValue } from "./serialize.js";
import { restore } from "./restore.js";
import { createBuiltinBindings } from "../interp/globals.js";
import { releaseObjectPrototype } from "../interp/object-model.js";
import { symbolRegistries } from "../interp/symbol-registry.js";
import { dump } from "../dump.js";
import { restore as restoreDump } from "../restore.js";

it.each([false, true])("rolls back registry ownership after failed restoration (forked: %s)", async forked => {
  const source = 'return Symbol.for("saved")';
  const result = await run('return [Symbol, Symbol.for("saved")]');
  assert(result.ok);
  const snapshot = serialize({source, currentAstNodeId: 1,
    scopeChain: [{id: "module", bindings: {value: result.returnValue}}],
    callStack: [], pendingPromises: [], moduleBindings: {}});
  const budget = new Budget(), child = forked ? budget.forkRealm() : undefined;
  const original = symbolRegistries.get(budget);
  const failure = new Error("reject final reconciliation");
  const reconcile = vi.spyOn(budget, "reconcileCompileData").mockImplementationOnce(() => { throw failure; });
  try {
    expect(() => restore(JSON.parse(JSON.stringify(snapshot)), {source, budget})).toThrow(failure);
    expect(symbolRegistries.get(budget)).toBe(original);
    if (child !== undefined) expect(symbolRegistries.get(budget)).toBe(symbolRegistries.get(child));
  } finally { reconcile.mockRestore(); }
});

it("does not restore the internal registry as a guest Map", async () => {
  const source = 'return [Symbol, Symbol.for("saved")]';
  const execution = run(source);
  const result = await execution;
  assert(result.ok);
  const snapshot = serialize({source, currentAstNodeId: 1,
    scopeChain: [{id: "module", bindings: {value: result.returnValue}}],
    callStack: [], pendingPromises: [], moduleBindings: {}});
  const owner = Object.values(snapshot.heap!).find(node => node.kind === "intrinsic" && node.symbolRegistry !== undefined);
  assert(owner?.kind === "intrinsic" && owner.symbolRegistry !== undefined && !Array.isArray(owner.symbolRegistry));
  snapshot.scopeChain[0].bindings.internal = owner.symbolRegistry;
  expect(() => restore(JSON.parse(JSON.stringify(snapshot)), {source})).toThrow();
  const publicSnapshot = JSON.parse(await dump(execution));
  const registry = Object.entries(publicSnapshot.heap).find(([, node]) => (node as {kind: string}).kind === "symbol-registry");
  assert(registry);
  publicSnapshot.bindings.internal = {kind: "ref", id: Number(registry[0])};
  expect(() => restoreDump(publicSnapshot, {source})).toThrow("Internal continuation records cannot be guest data");
});

it.each([false, true])("resumes public symbol checkpoints (legacy: %s)", async legacy => {
  const source = 'const saved=Symbol.for("key");await 0;return [saved===Symbol.for("key"),Symbol.keyFor(saved)]';
  const execution = run(source);
  const snapshot = JSON.parse(await dump(execution));
  if (legacy) {
    const heap = snapshot.heap as Record<string, {kind: string; symbolRegistry?: {id: number} | unknown[]; entries?: unknown[]}>;
    for (const node of Object.values(heap)) {
      if (node.kind !== "intrinsic" || node.symbolRegistry === undefined || Array.isArray(node.symbolRegistry)) continue;
      node.symbolRegistry = heap[String(node.symbolRegistry.id)].entries;
    }
    for (const [id, node] of Object.entries(heap)) if (node.kind === "symbol-registry") delete heap[id];
  }
  expect(await execution).toMatchObject({ok: true, returnValue: [true, "key"]});
  expect(await run(source, {snapshot: restoreDump(snapshot, {source})})).toMatchObject({ok: true, returnValue: [true, "key"]});
});

it.each([false, true])("preserves related registry identity through repeated checkpoints (populated: %s)", async populated => {
  const root = new Budget(), child = root.forkRealm();
  const source = "return 0";
  let values = [root, child].map(budget => createBuiltinBindings({ budget }).Symbol);
  try {
    if (populated) {
      const make = values[0].properties?.for;
      assert(isSandboxClosure(make));
      await invokeBuiltinClosure(make, ["before"], root, undefined, undefined);
    }
    for (let cycle = 0; cycle < 2; cycle++) {
      const saved = serialize({ source, currentAstNodeId: 1,
        scopeChain: [{id: "module", bindings: { values }}], callStack: [], pendingPromises: [], moduleBindings: {} });
      const restored = restore(JSON.parse(JSON.stringify(saved)), { source });
      const value = restored.currentScope.lookup("values").value;
      assert(Array.isArray(value) && value.every(isSandboxClosure));
      values = value;
      const symbols = [];
      for (const constructor of values) {
        const make = constructor.properties?.for;
        assert(isSandboxClosure(make));
        symbols.push(await invokeBuiltinClosure(make, [`after-${cycle}`], restored.budget, undefined, undefined));
      }
      expect(symbols[0]).toBe(symbols[1]);
      expect(values[0]).not.toBe(values[1]);
    }
  } finally { releaseObjectPrototype(root); releaseObjectPrototype(child); }
});

it.each([
  ["const symbol=Symbol.for('key');return ()=>[symbol===Symbol.for('key'),Symbol.keyFor(symbol)]", [true, "key"]],
  ["const keyFor=Symbol.keyFor;const symbol=Symbol.for('key');Symbol.keyFor=()=>'changed';return ()=>keyFor(symbol)", "key"],
  ["const make=Symbol.for;Symbol.for=()=>Symbol('other');const symbol=make('key');return ()=>make('key')===symbol", true],
  ["const key=Symbol.for('key');const object={[key]:7};const map=new Map([[key,object]]);return ()=>map.get(Symbol.for('key'))[Symbol.for('key')]", 7],
  ["class Box{#key=Symbol.for('key');read(){return this.#key===Symbol.for('key')}}const box=new Box();return ()=>box.read()", true],
  ["const key=Symbol.for('');const local=Symbol('');return ()=>[Symbol.keyFor(key),Symbol.keyFor(local),key!==local]", ["", undefined, true]]
] as const)("restores symbol registry identity: %s", async (source, expected) => {
  const result = await run(source);
  assert(result.ok);
  const snapshot = serialize({source, currentAstNodeId: 1,
    scopeChain: [{id: "module", bindings: {read: result.returnValue as RuntimeSnapshotValue}}],
    callStack: [], pendingPromises: [], moduleBindings: {}});
  const budget = new Budget();
  const binding = restore(JSON.parse(JSON.stringify(snapshot)), {source, budget}).currentScope.lookup("read");
  assert(binding.found && isSandboxClosure(binding.value));
  expect(await invokeBuiltinClosure(binding.value, [], budget, undefined, undefined)).toEqual(expected);
});

it.each(["legacy", "shared"].flatMap(format => ["duplicate-key", "wrong-owner", "wrong-kind", "wrong-description", "conflicting-registry"].map(mutation => [format, mutation])))("rejects malformed %s symbol registry snapshots: %s", async (format, mutation) => {
  const source = "const symbol=Symbol.for('key');return ()=>[symbol===Symbol.for('key'),Symbol.keyFor(symbol)]";
  const result = await run(source);
  assert(result.ok);
  const snapshot = serialize({source, currentAstNodeId: 1,
    scopeChain: [{id: "module", bindings: {read: result.returnValue as RuntimeSnapshotValue}}],
    callStack: [], pendingPromises: [], moduleBindings: {}});
  if (format === "legacy") for (const node of Object.values(snapshot.heap ?? {})) {
    if (node.kind !== "intrinsic" || node.symbolRegistry === undefined || Array.isArray(node.symbolRegistry)) continue;
    const reference = node.symbolRegistry;
    assert(reference !== null && typeof reference === "object" && "kind" in reference && reference.kind === "ref");
    const map = snapshot.heap![String(reference.id)];
    assert(map.kind === "symbol-registry");
    node.symbolRegistry = map.entries.map(([key, value]) => { assert(typeof key === "string"); return [key, value]; });
  }
  const node = Object.values(snapshot.heap ?? {}).find(node => node.kind === "intrinsic" && node.symbolRegistry !== undefined);
  assert(node?.kind === "intrinsic" && node.symbolRegistry !== undefined);
  const reference = node.symbolRegistry;
  let entries;
  if (Array.isArray(reference)) entries = reference;
  else {
    assert(reference !== null && typeof reference === "object" && "kind" in reference && reference.kind === "ref");
    const map = snapshot.heap![String(reference.id)];
    assert(map.kind === "symbol-registry");
    entries = map.entries;
  }
  if (mutation === "duplicate-key") entries.push(entries[0]);
  if (mutation === "wrong-owner") node.id = JSON.stringify(["Object"]);
  if (mutation === "wrong-kind") entries[0][1] = 7;
  if (mutation === "wrong-description") entries[0][0] = "other";
  if (mutation === "conflicting-registry") node.symbolRegistry = [];
  expect(() => restore(JSON.parse(JSON.stringify(snapshot)), {source, budget: new Budget()})).toThrow();
});

it("restores independent registries without sharing symbols between runs", async () => {
  const source = "const symbol=Symbol.for('key');return ()=>[symbol,Symbol.for('key'),Symbol.keyFor(symbol)]";
  const result = await run(source);
  assert(result.ok);
  const snapshot = serialize({source, currentAstNodeId: 1,
    scopeChain: [{id: "module", bindings: {read: result.returnValue as RuntimeSnapshotValue}}],
    callStack: [], pendingPromises: [], moduleBindings: {}});
  const symbols: unknown[] = [];
  for (let index = 0; index < 2; index++) {
    const budget = new Budget();
    const binding = restore(JSON.parse(JSON.stringify(snapshot)), {source, budget}).currentScope.lookup("read");
    assert(binding.found && isSandboxClosure(binding.value));
    const value = await invokeBuiltinClosure(binding.value, [], budget, undefined, undefined);
    assert(Array.isArray(value));
    expect(value[0]).toBe(value[1]);
    expect(value[2]).toBe("key");
    symbols.push(value[0]);
  }
  expect(symbols[0]).not.toBe(symbols[1]);
});

it("restores bare registry method aliases without a captured constructor", async () => {
  const source = "return [Symbol.for('key'),Symbol.for,Symbol.keyFor]";
  const result = await run(source);
  assert(result.ok && Array.isArray(result.returnValue));
  const [key, make, keyFor] = result.returnValue;
  const snapshot = serialize({source, currentAstNodeId: 1,
    scopeChain: [{id: "module", bindings: {key, make, keyFor} as Record<string, RuntimeSnapshotValue>}],
    callStack: [], pendingPromises: [], moduleBindings: {}});
  const budget = new Budget();
  const scope = restore(JSON.parse(JSON.stringify(snapshot)), {source, budget}).currentScope;
  const restoredKey = scope.lookup("key");
  const restoredMake = scope.lookup("make");
  const restoredKeyFor = scope.lookup("keyFor");
  assert(restoredKey.found && restoredMake.found && restoredKeyFor.found);
  assert(isSandboxClosure(restoredMake.value) && isSandboxClosure(restoredKeyFor.value));
  expect(await invokeBuiltinClosure(restoredMake.value, ["key"], budget, undefined, undefined)).toBe(restoredKey.value);
  expect(await invokeBuiltinClosure(restoredKeyFor.value, [restoredKey.value], budget, undefined, undefined)).toBe("key");
});
