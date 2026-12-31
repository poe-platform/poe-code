import { expect, it } from "vitest";
import { Budget } from "../interp/budget.js";
import { parseModule } from "../parse/parser.js";
import { validateInterpreterSnapshot } from "./validation.js";
import { validateGuestHeapNode } from "./guest-heap-validation.js";
import { serialize } from "./serialize.js";
import { restore } from "./restore.js";
import { restore as restoreDump } from "../restore.js";
import { serializeSafeJSSnapshot } from "./dump-format.js";
import {createSandboxRegex} from "../interp/values.js";

it.each([false, true])("restores numeric bindings below the source hash length (dump=%s)", publicDump => {
  const source = "return x;";
  let snapshot = serialize({source, currentAstNodeId: 1,
    scopeChain: [{id: "module", bindings: {x: 42}}],
    callStack: [], pendingPromises: [], moduleBindings: {}});
  snapshot = JSON.parse(JSON.stringify(snapshot));
  if (publicDump) snapshot = restoreDump(JSON.parse(serializeSafeJSSnapshot(snapshot)), {source});
  const restored = restore(snapshot, {source, budget: new Budget({stringLength: 1})});
  expect(restored.currentScope.lookup("x").value).toBe(42);
  expect(() => restore(snapshot, {source: "return 43;", budget: new Budget({stringLength: 1})}))
    .toThrow("source changed since snapshot was taken");
});

it.each([1, 2])("preserves admitted binding strings under a smaller admission budget (length=%s)", length => {
  const source = "return x;";
  const snapshot = serialize({source, currentAstNodeId: 1,
    scopeChain: [{id: "module", bindings: {x: "x".repeat(length)}}],
    callStack: [], pendingPromises: [], moduleBindings: {}});
  const restoreValue = () => restore(snapshot, {source, budget: new Budget({stringLength: 1})});
  expect(restoreValue().currentScope.lookup("x").value).toBe("x".repeat(length));
});

it.each([false, true])("preserves admitted RegExp source under a smaller admission budget (legacy=%s)", legacy => {
  const source = "return regex;", pattern = "x".repeat(129);
  const snapshot = serialize({source, currentAstNodeId: 1,
    scopeChain: [{id: "module", bindings: {regex: createSandboxRegex(pattern)}}],
    callStack: [], pendingPromises: [], moduleBindings: {}});
  if (legacy) {
    for (const node of Object.values(snapshot.heap ?? {}))
      if (node.kind === "regex-object") delete (node as {pattern?: unknown}).pattern;
  }
  const restored = restore(snapshot, {source, budget: new Budget({stringLength: 128})});
  expect(restored.currentScope.lookup("regex").value).toMatchObject({source: pattern});
});

it("accepts more than 100000 call frames without a call-depth budget and enforces explicit budgets", () => {
  const source = parseModule("return 1");
  const node = source.body[0]!;
  if (node.nodeId === undefined) throw new Error("Missing parsed node identity");
  const ast = new Map([[node.nodeId, node]]);
  const snapshot = {
    sourceHash: "test", currentAstNodeId: node.nodeId,
    scopeChain: [{ id: 1, bindings: {} }],
    callStack: Array.from({ length: 100001 }, () => ({ astNodeId: node.nodeId, scopeId: 1 })),
    pendingPromises: [], moduleBindings: {},
  };
  expect(() => validateInterpreterSnapshot(snapshot, ast, new Budget())).not.toThrow();
  expect(() => validateInterpreterSnapshot(snapshot, ast, new Budget({ maxCallDepth: 10000 }))).toThrow("call-depth limit");
});

it("does not impose an array allocation budget on promise aggregate counts by default", () => {
  const aggregate = {
    kind: "promise-aggregate", method: "race", size: 0x100000000, remaining: 0, iteration: "complete",
    values: { kind: "ref", id: 1 },
    capability: { promise: { kind: "ref", id: 2 }, resolve: { kind: "ref", id: 3 }, reject: { kind: "ref", id: 3 } },
  };
  const heap = { "1": { kind: "guest-array" }, "2": { kind: "guest-promise" }, "3": { kind: "promise-resolver" } };
  expect(() => validateGuestHeapNode(aggregate, heap)).not.toThrow();
  expect(() => validateGuestHeapNode(aggregate, heap, 100)).toThrow("aggregate iteration");
});


it("retains JavaScript array-length validity with an unlimited allocation budget", () => {
  const node = (length: number) => ({ kind: "guest-array", state: { properties: {
    extensible: true, properties: [["length", { kind: "data", value: length, writable: true, enumerable: false, configurable: false }]],
  } } });
  expect(() => validateGuestHeapNode(node(0xffffffff), {})).not.toThrow();
  expect(() => validateGuestHeapNode(node(0x100000000), {})).toThrow("Invalid guest array length");
  expect(() => validateGuestHeapNode(node(100), {}, 50)).toThrow("allocation limit");
});

it("restores admitted strings while enforcing aggregate data and array limits", () => {
  const source = parseModule("return 1");
  const node = source.body[0]!;
  if (node.nodeId === undefined) throw new Error("Missing parsed node identity");
  const ast = new Map([[node.nodeId, node]]);
  const text = "x".repeat(1_000_001);
  const snapshot = {
    sourceHash: "test", currentAstNodeId: node.nodeId,
    scopeChain: [{ id: 1, bindings: { text, items: Array(17).fill(text) } }],
    callStack: [], pendingPromises: [], moduleBindings: {}
  };
  expect(() => validateInterpreterSnapshot(snapshot, ast, new Budget())).not.toThrow();
  expect(() => validateInterpreterSnapshot(snapshot, ast, new Budget({ stringLength: 1_000_000 }))).not.toThrow();
  expect(() => validateInterpreterSnapshot(snapshot, ast, new Budget({ dataSize: 16_000_000 }))).toThrow("data limit");
  expect(() => validateInterpreterSnapshot(snapshot, ast, new Budget({ arrayLength: 16 }))).toThrow("array is too large");
});
