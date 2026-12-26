import { expect, it } from "vitest";
import { run } from "../run.js";
import { dump } from "../dump.js";
import { restore } from "../restore.js";
import { createSandboxClosure, createSandboxPromise, isSandboxClosure } from "../interp/values.js";
import { invokeBuiltinClosure } from "../interp/builtin-call.js";
import { inMemoryRunSnapshots, serializeSafeJSSnapshot } from "./dump-format.js";
import { serialize } from "./serialize.js";
import { restore as restoreHeap } from "./restore.js";

it.each(["ref", "promise", "undefined", "fn"])("preserves binding names and object fields resembling %s records", async kind => {
  const source = `const kind=${JSON.stringify(kind)}, id=12345, astNodeId=12345, capturedScopeId=12345;
    return {kind, id, astNodeId, capturedScopeId};`;
  let execution = run(source);
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(await execution).toMatchObject({ ok: true, returnValue: { kind, id: 12345, astNodeId: 12345, capturedScopeId: 12345 } });
    const snapshot = restore(JSON.parse(await dump(execution)), { source });
    execution = run(source, { snapshot });
  }
  expect(await execution).toMatchObject({ ok: true, returnValue: { kind, id: 12345, astNodeId: 12345, capturedScopeId: 12345 } });
});

it.each([false, true])("preserves tag-named interpreter bindings with public dump=%s", publicDump => {
  const source = "return 0;";
  let snapshot = serialize({ source, currentAstNodeId: 1,
    scopeChain: [{ id: "module", bindings: {kind: "ref", id: 12345} }],
    callStack: [], pendingPromises: [], moduleBindings: {} });
  if (publicDump) snapshot = restore(JSON.parse(serializeSafeJSSnapshot(snapshot)), { source });
  const scope = restoreHeap(snapshot, { source }).currentScope;
  expect(scope.lookup("kind").value).toBe("ref");
  expect(scope.lookup("id").value).toBe(12345);
});

it.each(["[1]", "new Float32Array([1])", "new Map([[1, 2]]).entries()", "/a/g[Symbol.matchAll]('a')"])(
  "preserves tag-named own properties on %s", async expression => {
    const source = `const value=${expression};value.kind="ref";value.id=12345;return [value.kind,value.id];`;
    const execution = run(source);
    expect(await execution).toMatchObject({ok: true, returnValue: ["ref", 12345]});
    const snapshot = restore(JSON.parse(await dump(execution)), {source});
    expect(await run(source, {snapshot})).toMatchObject({ok: true, returnValue: ["ref", 12345]});
  }
);

it("preserves function and promise metadata in existing replay snapshots", () => {
  const snapshot = {sourceHash: "source", bindings: {
    callback: createSandboxClosure(() => 0),
    promise: createSandboxPromise(new Promise(() => {}))
  }};
  inMemoryRunSnapshots.set(snapshot, undefined);
  const saved = JSON.parse(serializeSafeJSSnapshot(snapshot));
  expect(saved.bindings.callback.kind).toBe("fn");
  expect(saved.bindings.promise.kind).toBe("promise");
});

it.each(["call", "promise", "kind"])("does not read a guest %s accessor to classify snapshot data", async property => {
  const source = `const object={kind:${JSON.stringify(property === "promise" ? "promise" : "fn")},
    id:12345,astNodeId:1,capturedScopeId:"module",get ${property}(){throw "getter ran"}};
    return read=>read?object[${JSON.stringify(property)}]:7;`;
  const result = await run(source);
  if (!result.ok) throw result.error;
  const snapshot = serialize({source, currentAstNodeId: 1,
    scopeChain: [{id: "module", bindings: {read: result.returnValue}}],
    callStack: [], pendingPromises: [], moduleBindings: {}});
  const restored = restoreHeap(JSON.parse(JSON.stringify(snapshot)), {source});
  const read = restored.currentScope.lookup("read").value;
  if (!isSandboxClosure(read)) throw new Error("Missing restored function");
  expect(await invokeBuiltinClosure(read, [false], restored.budget, undefined, undefined)).toBe(7);
});
