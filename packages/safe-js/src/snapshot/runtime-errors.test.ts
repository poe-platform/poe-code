import {expect, it} from "vitest";
import {SandboxError, isFatalSandboxError} from "../interp/budget.js";
import {restore as restoreDump} from "../restore.js";
import {serializeSafeJSSnapshot} from "./dump-format.js";
import {serialize} from "./serialize.js";
import {restore} from "./restore.js";

it.each(["interpreter", "dump"])("preserves runtime error identity and fatality through %s checkpoints", format => {
  const source = "return 0;";
  for (const original of [new SandboxError("aborted"), new SandboxError("reentry"),
    new SandboxError({budget: "dataSize", current: 400, limit: 300}),
    new SandboxError({budget: "stringLength", current: Infinity, limit: 300})]) {
    let error = original;
    for (let cycle=0;cycle<2;cycle++) {
      let snapshot = serialize({source, currentAstNodeId: 1, scopeChain: [{id: "module", bindings: {error, alias: error}}],
        callStack: [], pendingPromises: [], moduleBindings: {}});
      if (format === "dump") {
        const dumped = restoreDump(JSON.parse(serializeSafeJSSnapshot({sourceHash: snapshot.sourceHash, bindings: {error, alias: error}})), {source});
        snapshot = {...snapshot, heap: dumped.heap, scopeChain: [{id: "module", bindings: dumped.bindings}]};
      }
      const scope = restore(JSON.parse(JSON.stringify(snapshot)), {source}).currentScope;
      const value = scope.lookup("error").value;
      expect(value).toBeInstanceOf(SandboxError);
      expect(value).toBe(scope.lookup("alias").value);
      expect(value).toMatchObject({code: original.code, message: original.message, stack: original.stack});
      expect(isFatalSandboxError(value)).toBe(isFatalSandboxError(original));
      if (!(value instanceof SandboxError)) throw new Error("Missing runtime error");
      error = value;
    }
  }
});
