import {expect, it} from "vitest";
import {Budget} from "./budget.js";
import {wrapCallerInjectedBindings} from "./host-bridge.js";
import {hostInputStates, type HostInputProgress} from "./host-input-state.js";
import {serialize, type RuntimeSnapshotValue} from "../snapshot/serialize.js";
import {restore} from "../snapshot/restore.js";
import {Scope} from "./scope.js";
import {deepCopyFromSandbox, measureSandboxData} from "./values.js";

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

it("accounts for pending module copies without traversing native resolver objects", () => {
  const native = {get unread(): never {throw new Error("Native getter must not run during accounting");}};
  const progress: HostInputProgress = {section: "module", moduleName: "input", index: 0,
    copied: {}, frames: [{input: native, kind: "object", index: 0, descriptorUnits: 0, copy: {saved: "x".repeat(1024)}}], copies: []};
  hostInputStates.set(progress, {seen: new Map([[native, progress.frames[0]!.copy!]])});
  const scope = new Scope();
  scope.moduleEnvironment = {available: ["input"], namespaces: {}, input: progress};
  expect(measureSandboxData(scope.retainedValues())).toBeGreaterThanOrEqual(1024);
  expect(measureSandboxData(scope.retainedDataRoots())).toBeGreaterThanOrEqual(1024);
});

it("retains a Set insertion when its final allocation charge fails", () => {
  const input = new Set([1, 2]);
  const progress: HostInputProgress = {index: 0, copied: {}, frames: [], copies: []};
  const identity = {id: (value: object) => value === input ? "input" : "cursor", resolve: () => input};
  hostInputStates.set(progress, {seen: new Map(), identity});
  expect(() => wrapCallerInjectedBindings({input}, {budget: new Budget({dataSize: 2})}, progress, identity))
    .toThrow(expect.objectContaining({code: "budgetExceeded"}));
  expect(progress.frames[0]).toMatchObject({kind: "set", phase: "commit", result: 2});
  const snapshot = JSON.parse(JSON.stringify(serialize({source: "0", currentAstNodeId: 0,
    scopeChain: [{id: "root", bindings: {execution: progress as unknown as RuntimeSnapshotValue}}],
    callStack: [], pendingPromises: [], moduleBindings: {}})));
  const replacement = new Set([9, 10]);
  const cursor = replacement.values(); cursor.next(); cursor.next();
  const restored = restore(snapshot, {source: "0"});
  const saved = restored.currentScope.lookup("execution");
  if (!saved.found) throw new Error("Missing input continuation");
  const copied = wrapCallerInjectedBindings({}, {budget: restored.budget}, saved.value as unknown as HostInputProgress, {
    id: value => value === replacement ? "input" : "cursor", resolve: id => id === "input" ? replacement : cursor
  });
  expect(deepCopyFromSandbox(copied.input)).toEqual(new Set([1, 2]));
});

it("accounts for native Symbol identities retained by an unfinished input copy",()=>{
  const progress: HostInputProgress={index:0,copied:{},frames:[],copies:[]};
  hostInputStates.set(progress,{seen:new Map(),symbols:new Set([Symbol("x".repeat(1024))])});
  expect(measureSandboxData([progress])).toBeGreaterThanOrEqual(1024);
});
