import {expect, it} from "vitest";
import {serializeSafeJSSnapshot} from "./dump-format.js";
import {restore as restoreDump} from "../restore.js";
import {restore} from "./restore.js";
import {serialize} from "./serialize.js";
import {createSandboxDate} from "../interp/date.js";
import {createSandboxBox} from "../interp/boxed.js";
import {getSandboxPrototype, setSandboxPrototype} from "../interp/object-model.js";

it.each(["array", "object", "buffer", "typed", "date", "boxed", "prototype"])("round-trips deep native %s heap nodes with aliases and cycles", kind => {
  const leaf: {root?: unknown} = {};
  let value: unknown = leaf;
  for (let depth = 0; depth < 4_096; depth++) {
    if (kind === "array") value = [value];
    else if (kind === "object") value = {next: value};
    else if (kind === "prototype") {
      const next = {};
      setSandboxPrototype(next, value as object);
      value = next;
    }
    else if (kind === "date" || kind === "boxed") {
      const next = kind === "date" ? createSandboxDate(17) : createSandboxBox("x");
      Object.defineProperty(next, "next", {value});
      Object.preventExtensions(next);
      value = next;
    }
    else {
      const buffer = new ArrayBuffer(0);
      Object.defineProperty(buffer, "next", {value, enumerable: true});
      value = kind === "typed" ? new Uint8Array(buffer) : new DataView(buffer);
    }
  }
  leaf.root = value;
  const source = "return 0";
  const empty = serialize({source, currentAstNodeId: 1, scopeChain: [], callStack: [], pendingPromises: [], moduleBindings: {}});
  const dumped = restoreDump(JSON.parse(serializeSafeJSSnapshot({sourceHash: empty.sourceHash, bindings: {value, alias: value}})), {source});
  const scope = restore({...empty, heap: dumped.heap, scopeChain: [{id: "module", bindings: dumped.bindings}]}, {source}).currentScope;
  const root = scope.lookup("value").value;
  expect(scope.lookup("alias").value).toBe(root);
  if (kind === "date" || kind === "boxed") {
    expect(Object.isExtensible(root)).toBe(false);
    expect(Object.getOwnPropertyDescriptor(root, "next")).toMatchObject({enumerable: false, writable: false, configurable: false});
    expect(kind === "date" ? Date.prototype.getTime.call(root) : String.prototype.valueOf.call(root)).toBe(kind === "date" ? 17 : "x");
  }
  let current: unknown = root;
  for (let depth = 0; depth < 4_096; depth++) {
    current = kind === "array" ? (current as unknown[])[0]
      : kind === "prototype" ? getSandboxPrototype(current as object)
      : kind === "object" || kind === "date" || kind === "boxed" ? (current as {next: unknown}).next
      : ((current as DataView).buffer as ArrayBuffer & {next: unknown}).next;
  }
  expect((current as {root: unknown}).root).toBe(root);
});
