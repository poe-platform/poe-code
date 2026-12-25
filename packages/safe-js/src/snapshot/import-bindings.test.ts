import {assert, expect, it} from "vitest";
import {interpret, Scope} from "../interp/interpreter.js";
import {invokeBuiltinClosure} from "../interp/builtin-call.js";
import {isSandboxClosure, measureSandboxData} from "../interp/values.js";
import {parseModule} from "../parse/parser.js";
import {serialize} from "./serialize.js";
import {restore} from "./restore.js";
import {serializeSafeJSSnapshot} from "./dump-format.js";
import {restore as restoreDump} from "../restore.js";
import {hashSource} from "../parse/hash.js";

it("rejects checkpoint import targets that do not resolve to local cells", async () => {
  const source = "{ return () => imported; }";
  const target = new Scope({local: 1});
  const importer = new Scope();
  importer.declareImport("imported", target, "local");
  const result = await interpret(parseModule(source).body[0]!, {scope: importer, useScopeDirectly: true});
  assert(result.ok);
  const dump = JSON.parse(serializeSafeJSSnapshot({version: 2, sourceHash: hashSource(source), bindings: {read: result.returnValue}}));
  const [id, frame] = Object.entries(dump.heap).find(([, node]: [string, any]) => node.kind === "scope-frame" && node.cells.some((cell: any) => cell.importTarget))! as [string, any];
  frame.cells.find((cell: any) => cell.importTarget).importTarget = {scope: {kind: "ref", id: Number(id)}, name: "imported"};
  expect(() => restoreDump(dump, {source})).toThrow("local binding");
  expect(() => restore({sourceHash: dump.sourceHash, currentAstNodeId: 1, heap: dump.heap,
    scopeChain: [{id: "module", bindings: dump.bindings}], callStack: [], pendingPromises: [], moduleBindings: {}}, {source})).toThrow("local binding");
});

it("reads imported values in binding snapshots and omits uninitialized targets", () => {
  const exporter = new Scope({ready: "value"});
  exporter.predeclare("waiting", "let");
  const importer = new Scope();
  importer.declareImport("ready", exporter, "ready");
  importer.declareImport("waiting", exporter, "waiting");
  expect(importer.snapshot().bindings).toEqual({ready: "value"});
  expect(importer.retainedValues()).toEqual(["value"]);
});

it("visits shared module ancestors once per capture", () => {
  let parent = new Scope({value: "root"});
  for (let index = 0; index < 20; index++) parent = parent.child({value: "parent"});
  let module = parent.child({local: "module"});
  for (let index = 0; index < 40; index++) {
    const next = parent.child({local: "module"});
    next.declareImport("previous", module, "local");
    module = next;
  }
  const roots = module.retainedDataRoots();
  expect(roots).toHaveLength(62);
  expect(new Set(roots).size).toBe(roots.length);
});

it("observes imported scopes' custom retained data readers", () => {
  const exporter = new Scope({value: "x".repeat(100)});
  let calls = 0;
  exporter.retainedDataRoots = () => { calls++; return ["y".repeat(500)]; };
  const importer = new Scope();
  importer.declareImport("value", exporter, "value");
  expect(measureSandboxData(importer.retainedDataRoots())).toBe(500);
  expect(calls).toBe(1);
});

it("accounts for cyclic imported environments and later assignments", () => {
  const first = new Scope(), second = new Scope();
  first.declare("left", "let", "x".repeat(1000));
  second.declare("right", "let", "y".repeat(2000));
  first.declareImport("right", second, "right");
  second.declareImport("left", first, "left");
  const initial = measureSandboxData(first.retainedDataRoots());
  expect(initial).toBeGreaterThanOrEqual(3000);
  second.assign("right", "z".repeat(4000));
  expect(measureSandboxData(first.retainedDataRoots()) - initial).toBe(2000);
});

it("accounts for deep import chains without using the native call stack", () => {
  const first = new Scope({value: "root"});
  let scope = first;
  for (let index = 0; index < 4096; index++) {
    const next = new Scope({value: "next"});
    next.declareImport("previous", scope, "value");
    scope = next;
  }
  first.declareImport("last", scope, "value");
  expect(measureSandboxData(scope.retainedDataRoots())).toBe(4097 * 4);
});

it.each([false, true])("preserves live import cells through repeated checkpoints (uninitialized: %s)", async uninitialized => {
  const source = "{ return [() => {try{return imported}catch(e){return e.name}}, v => local = v, () => alias, v => {try{imported=v}catch(e){return e.name}}]; }";
  const target = new Scope();
  if (uninitialized) target.predeclare("local", "let");
  else target.declare("local", "let", 1);
  const scope = target.child();
  scope.declareImport("imported", target, "local");
  scope.declareAlias("alias", "imported");
  const result = await interpret(parseModule(source).body[0]!, {scope, useScopeDirectly: true});
  assert(result.ok && Array.isArray(result.returnValue));
  let functions = result.returnValue;
  for (let cycle = 0; cycle < 3; cycle++) {
    const saved = serialize({source, currentAstNodeId: 1, scopeChain: [{id: "root", bindings: {functions}}],
      callStack: [], pendingPromises: [], moduleBindings: {}});
    const portable = restoreDump(JSON.parse(serializeSafeJSSnapshot({version: 2, sourceHash: saved.sourceHash, bindings: {functions}})), {source});
    saved.heap = portable.heap;
    saved.scopeChain[0]!.bindings.functions = portable.bindings.functions;
    const restored = restore(JSON.parse(JSON.stringify(saved)), {source});
    const binding = restored.currentScope.lookup("functions").value;
    assert(Array.isArray(binding));
    functions = binding;
    const [read, write, alias, invalidWrite] = functions;
    assert(isSandboxClosure(read) && isSandboxClosure(write) && isSandboxClosure(alias) && isSandboxClosure(invalidWrite));
    const invoke = (fn: typeof read, args: number[] = []) => invokeBuiltinClosure(fn, args, restored.budget, undefined, undefined);
    if (uninitialized) {
      expect(await invoke(read)).toBe("ReferenceError");
    } else {
      expect(await invoke(read)).toBe(cycle + 1);
      await invoke(write, [cycle + 2]);
      expect(await invoke(read)).toBe(cycle + 2);
      expect(await invoke(alias)).toBe(cycle + 2);
      expect(await invoke(invalidWrite, [99])).toBe("TypeError");
      expect(await invoke(read)).toBe(cycle + 2);
    }
  }
});
