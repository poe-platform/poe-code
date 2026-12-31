import {expect, it} from "vitest";
import {createSandboxRegex, createSandboxRegexFromPattern, getRegexProperties, getSandboxRegexPattern, isSandboxRegex, type SandboxValue} from "../interp/values.js";
import {matchRegex} from "../interp/regex/engine.js";
import {serialize} from "./serialize.js";
import {restore} from "./restore.js";
import {serializeSafeJSSnapshot} from "./dump-format.js";
import {restore as restoreDump} from "../restore.js";

it.each(["lastIndex", "property", "symbol"])("restores deep RegExp %s graphs with compiled identity and descriptors", kind => {
  const symbol = Symbol("next"), key = kind === "symbol" ? symbol : kind === "lastIndex" ? "lastIndex" : "next";
  const leaf: {root?: SandboxValue} = {};
  let value: SandboxValue = leaf;
  const pattern = getSandboxRegexPattern(createSandboxRegex("(?<part>x)", "dg"));
  for (let depth = 0; depth < 4096; depth++) {
    const regex = createSandboxRegexFromPattern("(?<part>x)", "dg", pattern);
    Object.defineProperty(getRegexProperties(regex), key, {value, writable: false, configurable: false, enumerable: false});
    Object.preventExtensions(getRegexProperties(regex));
    value = regex;
  }
  leaf.root = value;
  const source = "return 0";
  let restoredKey: string | symbol = key;
  for (const format of ["snapshot", "dump"]) {
    let snapshot = serialize({source, currentAstNodeId: 1, scopeChain: [{id: "module", bindings: {value, alias: value, key: restoredKey}}],
      callStack: [], pendingPromises: [], moduleBindings: {}});
    if (format === "dump") {
      const dumped = restoreDump(JSON.parse(serializeSafeJSSnapshot({sourceHash: snapshot.sourceHash, bindings: {value, alias: value, key: restoredKey}})), {source});
      snapshot = {...snapshot, heap: dumped.heap, scopeChain: [{id: "module", bindings: dumped.bindings}]};
    }
    const scope = restore(JSON.parse(JSON.stringify(snapshot)), {source}).currentScope;
    value = scope.lookup("value").value;
    restoredKey = scope.lookup("key").value as string | symbol;
    expect(scope.lookup("alias").value).toBe(value);
    if (!isSandboxRegex(value)) throw new Error("Missing RegExp");
    const restoredPattern = getSandboxRegexPattern(value);
    expect(matchRegex(restoredPattern, "x")).toMatchObject({text: "x", groups: {part: "x"}});
    let current = value as SandboxValue;
    for (let depth = 0; depth < 4096; depth++) {
      if (!isSandboxRegex(current)) throw new Error("Missing nested RegExp");
      expect(getSandboxRegexPattern(current)).toBe(restoredPattern);
      const properties = getRegexProperties(current);
      expect(Object.isExtensible(properties)).toBe(false);
      const descriptor = Object.getOwnPropertyDescriptor(properties, restoredKey)!;
      expect(descriptor).toMatchObject({writable: false, configurable: false, enumerable: false});
      current = descriptor.value;
    }
    expect((current as typeof leaf).root).toBe(value);
  }
});
