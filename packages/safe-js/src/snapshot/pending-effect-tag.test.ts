import {expect, it} from "vitest";
import {serialize} from "./serialize.js";
import {restore} from "./restore.js";

it.each([false, true])("preserves pending-effect metadata separately from guest data (shared=%s)", shared => {
  const sideEffectTag = {kind: "host-call-side-effect", callId: "agent-spawn-1", moduleId: "agent", operation: "spawn"};
  const snapshot = serialize({source: "", currentAstNodeId: 0,
    scopeChain: [{id: "root", bindings: shared ? {tag: sideEffectTag} : {}}],
    callStack: [], pendingPromises: [{id: sideEffectTag.callId, moduleId: "agent", operation: "spawn", sideEffectTag}],
    moduleBindings: {}});
  expect(snapshot.pendingPromises[0]!.sideEffectTag).toEqual(sideEffectTag);
  if (shared) expect(snapshot.scopeChain[0]!.bindings.tag).toMatchObject({kind: "ref"});
  const restored = restore(JSON.parse(JSON.stringify(snapshot)), {source: ""});
  expect(restored.pendingPromises[0]!.resumePolicy).toEqual({kind: "read-side-effect", sideEffectTag});
  if (shared) expect(restored.currentScope.lookup("tag")).toMatchObject({found: true, value: sideEffectTag});
});
