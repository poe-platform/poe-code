import {expect, it} from "vitest";
import {Budget} from "./budget.js";
import {wrapCallerInjectedBindings} from "./host-bridge.js";
import {hostInputStates, type HostInputProgress} from "./host-input-state.js";
import {serialize, type RuntimeSnapshotValue} from "../snapshot/serialize.js";
import {restore} from "../snapshot/restore.js";
import {deepCopyFromSandbox} from "./values.js";

it("retains a Date value read before its allocation fails", () => {
  const input = new Date(1234);
  const progress: HostInputProgress = {index: 0, copied: {}, frames: [], copies: []};
  const identity = {id: () => "input", resolve: () => input};
  hostInputStates.set(progress, {seen: new Map(), identity});
  expect(() => wrapCallerInjectedBindings({input}, {budget: new Budget({dataSize: 8})}, progress, identity))
    .toThrow(expect.objectContaining({code: "budgetExceeded"}));
  const snapshot = JSON.parse(JSON.stringify(serialize({source: "0", currentAstNodeId: 0,
    scopeChain: [{id: "root", bindings: {execution: progress as unknown as RuntimeSnapshotValue}}],
    callStack: [], pendingPromises: [], moduleBindings: {}})));
  input.setTime(9999);
  const restored = restore(snapshot, {source: "0"});
  const saved = restored.currentScope.lookup("execution");
  if (!saved.found) throw new Error("Missing input continuation");
  const copied = wrapCallerInjectedBindings({}, {budget: restored.budget}, saved.value as unknown as HostInputProgress, identity);
  expect(deepCopyFromSandbox(copied.input)).toEqual(new Date(1234));
});

it.each([{regexCompileAllocations: 15}, {regexCompileAllocations: 30}, {regexCompileAllocations: 50}, {arrayLength: 1}])("retains a RegExp parser after its allocation fails (%j)", limits => {
  const input = /a(b|c){2,3}d/g;
  const progress: HostInputProgress = {index: 0, copied: {}, frames: [], copies: []};
  const identity = {id: () => "input", resolve: () => input};
  hostInputStates.set(progress, {seen: new Map(), identity});
  expect(() => wrapCallerInjectedBindings({input}, {budget: new Budget(limits)}, progress, identity))
    .toThrow(expect.objectContaining({code: "budgetExceeded"}));
  const snapshot = JSON.parse(JSON.stringify(serialize({source: "0", currentAstNodeId: 0,
    scopeChain: [{id: "root", bindings: {execution: progress as unknown as RuntimeSnapshotValue}}],
    callStack: [], pendingPromises: [], moduleBindings: {}})));
  const restored = restore(snapshot, {source: "0"});
  const saved = restored.currentScope.lookup("execution");
  if (!saved.found) throw new Error("Missing input continuation");
  const copied = wrapCallerInjectedBindings({}, {budget: restored.budget}, saved.value as unknown as HostInputProgress, identity);
  expect(deepCopyFromSandbox(copied.input)).toEqual(input);
});
