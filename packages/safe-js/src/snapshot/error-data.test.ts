import { describe, expect, it } from "vitest";

import { Budget } from "../interp/budget.js";
import { createSubsetErrorValue, isSandboxErrorConstructorInstance } from "../interp/exceptions.js";
import { createSandboxRegex, deepCopyToSandbox, isSandboxRegex } from "../interp/values.js";
import { markDescriptorObject } from "../interp/object-model.js";
import { parseModule } from "../parse/parser.js";
import { hashSource } from "../parse/hash.js";
import { restore as restoreDump } from "../restore.js";
import { serializeSafeJSSnapshot } from "./dump-format.js";
import { decodeReplayData, encodeReplayData } from "./replay-data.js";
import { restore } from "./restore.js";
import { serialize } from "./serialize.js";
import { SnapshotValidationError, validateDumpEnvelope } from "./validation.js";

describe("error identity in snapshot data", () => {
  it.each(["interpreter", "dump"].flatMap(format => ["object", "array", "regex", "regex-undefined"].map(kind => ({format, kind}))))("preserves unaliased $kind binding data through $format", ({format, kind}) => {
    const source = "return 0;";
    const value = kind === "array" ? Object.assign([1], {kind: "ref", id: 12345})
      : kind === "regex" || kind === "regex-undefined" ? createSandboxRegex("a", "g")
      : { child: { value: 42 }, ["__proto__"]: "own data",
      reference: { kind: "ref", id: 12345 }, promise: { kind: "promise", id: "guest data" },
      empty: { kind: "undefined" } };
    if (kind === "regex-undefined" && isSandboxRegex(value)) value.lastIndex = undefined;
    const encoded = encodeReplayData(value);
    let current = value;
    for (let cycle = 0; cycle < 2; cycle++) {
      let snapshot = serialize({ source, currentAstNodeId: 1,
        scopeChain: [{ id: "module", bindings: { value: current } }],
        callStack: [], pendingPromises: [], moduleBindings: {} });
      if (format === "dump") {
        const dumped = restoreDump(JSON.parse(serializeSafeJSSnapshot({ sourceHash: snapshot.sourceHash,
          bindings: { value: current } })), { source });
        snapshot = { ...snapshot, heap: dumped.heap, scopeChain: [{ id: "module", bindings: dumped.bindings }] };
      }
      const binding = restore(JSON.parse(JSON.stringify(snapshot)), { source }).currentScope.lookup("value");
      if (!binding.found) throw new Error("Missing restored value");
      expect(encodeReplayData(binding.value)).toEqual(encoded);
      current = binding.value as typeof value;
    }
  });

  it.each(["interpreter", "dump"].flatMap(format => [false, true].flatMap(nullPrototype => [false, true].flatMap(descriptors =>
    [false, true].map(error => ({ format, nullPrototype, descriptors, error }))))))(
    "preserves replay provenance through heap restore: %j", ({ format, nullPrototype, descriptors, error }) => {
      const value = error ? createSubsetErrorValue("Error", "failed", [], new Budget()) : { message: "failed" };
      Object.defineProperty(value, "__proto__", { value: "own data", writable: true, enumerable: true, configurable: true });
      if (nullPrototype) Object.setPrototypeOf(value, null);
      if (descriptors) {
        Object.defineProperty(value, "message", { enumerable: false });
        markDescriptorObject(value);
      }
      const encoded = descriptors ? undefined : encodeReplayData(value);
      const source = "return 0;";
      for (let cycle = 0, current = value; cycle < 2; cycle++) {
        let snapshot = serialize({ source, currentAstNodeId: 1,
          scopeChain: [{ id: "module", bindings: { value: current, ...(error ? {} : { alias: current }) } }],
          callStack: [], pendingPromises: [], moduleBindings: {} });
        if (format === "dump") {
          const dumped = restoreDump(JSON.parse(serializeSafeJSSnapshot({ sourceHash: snapshot.sourceHash,
            bindings: { value: current, ...(error ? {} : { alias: current }) } })), { source });
          snapshot = { ...snapshot, heap: dumped.heap, scopeChain: [{ id: "module", bindings: dumped.bindings }] };
        }
        const scope = restore(JSON.parse(JSON.stringify(snapshot)), { source }).currentScope;
        const binding = scope.lookup("value");
        if (!binding.found) throw new Error("Missing restored value");
        if (!error) expect(scope.lookup("alias").value).toBe(binding.value);
        expect(isSandboxErrorConstructorInstance(binding.value, "Error")).toBe(error);
        expect(Object.getPrototypeOf(binding.value)).toBe(nullPrototype ? null : Object.prototype);
        expect(Object.getOwnPropertyDescriptors(binding.value)).toEqual(Object.getOwnPropertyDescriptors(value));
        if (encoded !== undefined) expect(encodeReplayData(binding.value)).toEqual(encoded);
        current = binding.value as typeof value;
      }
    }
  );

  it.each(["Error", "TypeError", "AgentSpawnError"])(
    "preserves %s identity independently of its mutable name",
    (name) => {
      const failure = createSubsetErrorValue(name, "failed", [], new Budget());
      failure.name = "renamed";
      const copied = deepCopyToSandbox(failure);
      const replayed = decodeReplayData(JSON.parse(JSON.stringify(encodeReplayData(copied))));
      const source = "return 0;";
      const snapshot = serialize({
        source,
        currentAstNodeId: parseModule(source).body[0].nodeId!,
        scopeChain: [{ id: "module", bindings: { failure } }],
        callStack: [],
        pendingPromises: [],
        moduleBindings: {}
      });
      const binding = restore(JSON.parse(JSON.stringify(snapshot)), { source }).currentScope.lookup(
        "failure"
      );
      expect(binding.found).toBe(true);
      if (!binding.found) throw new Error("Missing restored error");
      for (const value of [copied, replayed, binding.value]) {
        expect(isSandboxErrorConstructorInstance(value, "Error")).toBe(true);
        expect(isSandboxErrorConstructorInstance(value, "TypeError")).toBe(name === "TypeError");
        expect(value).toMatchObject({ name: "renamed", message: "failed" });
      }
    }
  );

  it("does not infer error identity from ordinary object fields", () => {
    const value = { name: "TypeError", message: "failed", stack: "TypeError: failed" };
    const restored = decodeReplayData(JSON.parse(JSON.stringify(encodeReplayData(value))));

    expect(isSandboxErrorConstructorInstance(restored, "Error")).toBe(false);
  });

  it("records error identity in public dumps even without aliases", () => {
    const failure = createSubsetErrorValue("TypeError", "failed", [], new Budget());
    const dumped = JSON.parse(
      serializeSafeJSSnapshot({ sourceHash: hashSource("return 0;"), failure })
    );

    expect(dumped.failure).toMatchObject({ kind: "ref" });
    expect(dumped.heap[String(dumped.failure.id)]).toMatchObject({
      kind: "object",
      errorType: "TypeError"
    });
    expect(() => validateDumpEnvelope(dumped)).not.toThrow();
  });

  it.each([null, "Function", "AgentSpawnError", 7, {}])(
    "rejects invalid replay error metadata %j",
    (errorType) => {
      const encoded = encodeReplayData({ name: "Error" });
      Reflect.set(encoded.nodes[0], "errorType", errorType);

      expect(() => decodeReplayData(encoded)).toThrow("error metadata");
    }
  );

  it.each(["object", "array"])("rejects invalid %s error metadata in dump heaps", (kind) => {
    const snapshot = {
      version: 1,
      sourceHash: hashSource("return 0;"),
      value: { kind: "ref", id: 1 },
      heap: {
        "1": { kind, errorType: kind === "array" ? "Error" : "Function", entries: {}, items: [] }
      }
    };

    expect(() => validateDumpEnvelope(snapshot)).toThrow(SnapshotValidationError);
  });

  it.each([
    { kind: "map", entries: [] },
    { kind: "set", values: [] },
    { kind: "regex", source: "", flags: "", lastIndex: 0 }
  ])("rejects error metadata on replay $kind values", (node) => {
    const encoded = encodeReplayData({});
    encoded.nodes[0] = { ...node, errorType: "Error" } as (typeof encoded.nodes)[number];

    expect(() => decodeReplayData(encoded)).toThrow("error metadata");
  });
});
