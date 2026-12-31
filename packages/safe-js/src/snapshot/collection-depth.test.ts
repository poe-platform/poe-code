import {expect, it} from "vitest";
import {createSandboxMap, createSandboxSet, getCollectionProperties, isSandboxMap, isSandboxSet, type SandboxValue} from "../interp/values.js";
import {getSandboxPrototype, setSandboxPrototype} from "../interp/object-model.js";
import {serialize} from "./serialize.js";
import {restore} from "./restore.js";
import {serializeSafeJSSnapshot} from "./dump-format.js";
import {restore as restoreDump} from "../restore.js";

it.each(["map-value", "map-key", "set-value", "map-property", "set-property", "map-prototype", "set-prototype"])(
  "restores deep %s chains with aliases and cycles across repeated checkpoints", kind => {
    const leaf: {root?: SandboxValue} = {};
    let value: SandboxValue = leaf;
    for (let depth = 0; depth < 4096; depth++) {
      const next = kind.startsWith("map") ? createSandboxMap() : createSandboxSet();
      if (kind.endsWith("property")) Object.defineProperty(getCollectionProperties(next), "next", {value});
      else if (kind.endsWith("prototype")) setSandboxPrototype(next, value as object);
      else if (isSandboxMap(next)) next.entries.set(kind === "map-key" ? value : 0, kind === "map-key" ? 0 : value);
      else next.values.add(value);
      value = next;
    }
    leaf.root = value;
    const source = "return 0";
    const empty = serialize({source, currentAstNodeId: 1, scopeChain: [], callStack: [], pendingPromises: [], moduleBindings: {}});
    for (const format of ["dump", "snapshot"]) {
      const dumped = format === "dump" ? restoreDump(JSON.parse(serializeSafeJSSnapshot({sourceHash: empty.sourceHash, bindings: {value, alias: value}})), {source}) : undefined;
      const snapshot = dumped === undefined
        ? serialize({source, currentAstNodeId: 1, scopeChain: [{id: "module", bindings: {value, alias: value}}], callStack: [], pendingPromises: [], moduleBindings: {}})
        : {...empty, heap: dumped.heap, scopeChain: [{id: "module", bindings: dumped.bindings}]};
      const scope = restore(JSON.parse(JSON.stringify(snapshot)), {source}).currentScope;
      value = scope.lookup("value").value;
      expect(scope.lookup("alias").value).toBe(value);
      let current = value;
      for (let depth = 0; depth < 4096; depth++) {
        if (!isSandboxMap(current) && !isSandboxSet(current)) throw new Error("Missing collection");
        if (kind.endsWith("property")) {
          const descriptor = Object.getOwnPropertyDescriptor(getCollectionProperties(current), "next")!;
          expect(descriptor).toMatchObject({writable: false, configurable: false, enumerable: false});
          current = descriptor.value;
        } else if (kind.endsWith("prototype")) current = getSandboxPrototype(current) as SandboxValue;
        else if (isSandboxMap(current)) current = kind === "map-key" ? current.entries.keys().next().value! : current.entries.get(0);
        else current = current.values.values().next().value!;
      }
      expect((current as typeof leaf).root).toBe(value);
    }
  }
);
