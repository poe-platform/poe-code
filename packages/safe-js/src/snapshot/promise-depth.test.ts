import {expect, it} from "vitest";
import {createSandboxPromise, getPromiseProperties, isSandboxPromise, type SandboxValue} from "../interp/values.js";
import {promiseStates} from "../interp/promise-state.js";
import {serialize} from "./serialize.js";
import {restore} from "./restore.js";
import {serializeSafeJSSnapshot} from "./dump-format.js";
import {restore as restoreDump} from "../restore.js";

it.each(["fulfilled", "rejected", "property", "symbol"])("restores deep Promise %s graphs with settlement and property identity", async kind => {
  let key: string | symbol = kind === "symbol" ? Symbol("next") : "next";
  const leaf: {root?: SandboxValue} = {};
  let value: SandboxValue = leaf;
  for (let depth = 0; depth < 4096; depth++) {
    const promise = createSandboxPromise(kind === "rejected" ? Promise.reject(value)
      : Promise.resolve(kind === "fulfilled" ? {next: value} : undefined), {trackReplay: false});
    if (kind === "property" || kind === "symbol") {
      Object.defineProperty(getPromiseProperties(promise), key, {value, writable: false, configurable: false, enumerable: false});
      Object.preventExtensions(getPromiseProperties(promise));
    }
    value = promise;
  }
  leaf.root = value;
  await Promise.resolve();
  const source = "return 0";
  for (const format of ["snapshot", "dump"]) {
    let snapshot = serialize({source, currentAstNodeId: 1, scopeChain: [{id: "module", bindings: {value, alias: value, key}}],
      callStack: [], pendingPromises: [], moduleBindings: {}});
    if (format === "dump") {
      const dumped = restoreDump(JSON.parse(serializeSafeJSSnapshot({sourceHash: snapshot.sourceHash, bindings: {value, alias: value, key}})), {source});
      snapshot = {...snapshot, heap: dumped.heap, scopeChain: [{id: "module", bindings: dumped.bindings}]};
    }
    const scope = restore(JSON.parse(JSON.stringify(snapshot)), {source}).currentScope;
    value = scope.lookup("value").value;
    key = scope.lookup("key").value as string | symbol;
    expect(scope.lookup("alias").value).toBe(value);
    let current = value;
    for (let depth = 0; depth < 4096; depth++) {
      if (!isSandboxPromise(current)) throw new Error("Missing nested Promise");
      const state = promiseStates.get(current)!;
      expect(state.status).toBe(kind === "rejected" ? "rejected" : "fulfilled");
      if (kind === "property" || kind === "symbol") {
        const properties = getPromiseProperties(current);
        expect(Object.isExtensible(properties)).toBe(false);
        const descriptor = Object.getOwnPropertyDescriptor(properties, key)!;
        expect(descriptor).toMatchObject({writable: false, configurable: false, enumerable: false});
        current = descriptor.value;
      } else if (state.status !== "pending") {
        current = kind === "fulfilled" ? (state.value as {next: SandboxValue}).next : state.value;
      }
    }
    expect((current as typeof leaf).root).toBe(value);
    if (!isSandboxPromise(value)) throw new Error("Missing root Promise");
    const state = promiseStates.get(value)!;
    if (state.status === "rejected") await expect(value.promise).rejects.toBe(state.value);
    else if (state.status === "fulfilled") await expect(value.promise).resolves.toBe(state.value);
  }
});
