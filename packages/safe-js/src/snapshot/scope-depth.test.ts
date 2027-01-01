import {expect, it} from "vitest";
import {parseModule} from "../parse/parser.js";
import {createExecutionRoot} from "../parse/execution-root.js";
import {interpret} from "../interp/interpreter.js";
import {Scope} from "../interp/scope.js";
import {isSandboxClosure} from "../interp/values.js";
import {serialize} from "./serialize.js";
import {restore} from "./restore.js";
import {serializeSafeJSSnapshot} from "./dump-format.js";
import {restore as restoreDump} from "../restore.js";

it("executes closures over deep lexical parents across repeated portable restores", async () => {
  const source = "return () => ++target", root = new Scope();
  root.declare("target", "let", 0);
  let scope = root;
  for (let depth = 0; depth < 8192; depth++) scope = scope.child();
  const result = await interpret(createExecutionRoot(parseModule(source)), {scope});
  expect(result.ok).toBe(true);
  let fn = result.returnValue;
  if (!isSandboxClosure(fn)) throw new Error("Missing captured function");
  expect(await fn.call([])).toBe(1);
  let expected = 2;
  for (const format of ["snapshot", "dump"]) {
    let snapshot = serialize({source, currentAstNodeId: 1, scopeChain: [{id: "module", bindings: {fn, alias: fn}}],
      callStack: [], pendingPromises: [], moduleBindings: {}});
    if (format === "dump") {
      const dumped = restoreDump(JSON.parse(serializeSafeJSSnapshot({sourceHash: snapshot.sourceHash, bindings: {fn, alias: fn}})), {source});
      snapshot = {...snapshot, heap: dumped.heap, scopeChain: [{id: "module", bindings: dumped.bindings}]};
    }
    const restored = restore(JSON.parse(JSON.stringify(snapshot)), {source}).currentScope;
    fn = restored.lookup("fn").value;
    expect(restored.lookup("alias").value).toBe(fn);
    if (!isSandboxClosure(fn)) throw new Error("Missing restored function");
    expect(await fn.call([])).toBe(expected++);
    expect(root.lookup("target")).toMatchObject({value: 1});
  }
});
