import {expect, it} from "vitest";
import {Budget, createRealm, dump, run} from "./index.js";

it.each(["Map", "Set"].flatMap(kind => ["binding", "entry", "module", "source-module", "extension", "realm"].map(mode => ({kind, mode}))))(
  "retains partial native $kind copying at a $mode checkpoint", async ({kind, mode}) => {
  const child = {before: 7, large: "x".repeat(256)};
  const input = kind === "Map" ? new Map<unknown, unknown>([["first", 3], ["child", child]]) : new Set([3, child]);
  const result = kind === "Map" ? '[input.get("first"),input.get("child").before]' : '[...input].map(x=>typeof x==="number"?x:x.before)';
  const source = mode === "entry" ? `export default input=>${result}`
    : mode === "module" || mode === "source-module" ? `import {input} from "inputs";${mode === "source-module" ? "export const result=" : "return "}${result}` : `return ${result}`;
  const options = {...(mode === "entry" ? {entryPointArgs: [input]} : mode === "module" || mode === "source-module" ? {modules: {inputs: {input}}} : {bindings: {input}}),
    ...(mode === "extension" ? {extensions: []} : {}), ...(mode === "source-module" ? {sourceType: "module" as const} : {}), hostInputIdentity: {
    id: value => value === input ? "input" : value === child ? "child" : "cursor", resolve: id => id === "input" ? input : child}};
  const realm = mode === "realm" ? createRealm({...options, budget: new Budget({stringLength: 128})}) : undefined;
  const first = realm === undefined ? run(source, {...options, budget: new Budget({stringLength: 128})}) : realm.evaluate(source);
  await expect(first).rejects.toMatchObject({budget: "stringLength"});
  let snapshot;
  try {snapshot = JSON.parse(await dump(realm ?? first, {onFailure: "checkpoint"}));}
  finally {await realm?.close();}
  const restoredChild = {before: 99, large: "changed"};
  const restoredInput = kind === "Map" ? new Map<unknown, unknown>([["first", 99], ["child", restoredChild]]) : new Set([99, restoredChild]);
  const cursor = restoredInput instanceof Map ? restoredInput.entries() : restoredInput.values();
  // The host reconnects its cursor after the pending second entry.
  cursor.next(); cursor.next();
  const restoredOptions = {snapshot, ...(mode === "extension" ? {extensions: []} : {}), hostInputIdentity: {
    id: value => value === restoredInput ? "input" : value === restoredChild ? "child" : "cursor",
    resolve: id => id === "input" ? restoredInput : id === "child" ? restoredChild : cursor
  }};
  const restoredRealm = mode === "realm" ? createRealm(restoredOptions) : undefined;
  try {
    expect(await (restoredRealm === undefined ? run(source, restoredOptions) : restoredRealm.evaluate(source)))
      .toMatchObject({ok: true, returnValue: mode === "source-module" ? {result: [3, 7]} : [3, 7]});
  } finally {await restoredRealm?.close();}
});

it.each(["Map", "Set"])("observes native %s mutations performed while copying an earlier element", async kind => {
  const child = {value: 7};
  const input = kind === "Map" ? new Map<unknown, unknown>([["first", child], ["deleted", 2]]) : new Set<unknown>([child, 2]);
  Object.defineProperty(child, "then", {configurable: true, get() {
    Reflect.deleteProperty(child, "then");
    if (input instanceof Map) {input.delete("deleted");input.set("added", 9);}
    else {input.delete(2);input.add(9);}
    return undefined;
  }});
  expect(await run(kind === "Map" ? 'return [...input.keys()]' : 'const values=[...input];return [(await values[0]).value,values[1]]', {bindings: {input}}))
    .toMatchObject({ok: true, returnValue: kind === "Map" ? ["first", "added"] : [7, 9]});
});

it.each(["Map", "Set"])("keeps a recovered %s cursor live through successive checkpoints", async kind => {
  let mutations = 0;
  const originalLater = {value: 7};
  const child = {large: "x".repeat(256), later: originalLater};
  const input = kind === "Map" ? new Map<unknown, unknown>([["first", 0], ["child", child], ["deleted", 2]]) : new Set<unknown>([0, child, 2]);
  const source = `const values=[...input${kind === "Map" ? ".values()" : ""}];return [values[0],(await values[1].later).value,values[2]]`;
  const first = run(source, {bindings: {input}, budget: new Budget({stringLength: 128}), hostInputIdentity: {
    id: value => value === input ? "input" : value === child ? "child" : value === originalLater ? "later" : "cursor",
    resolve: id => id === "input" ? input : id === "child" ? child : originalLater
  }});
  await expect(first).rejects.toMatchObject({budget: "stringLength"});
  let snapshot = JSON.parse(await dump(first, {onFailure: "checkpoint"}));
  for (let cycle = 0; cycle < 2; cycle++) {
    const later = {value: 7};
    const restoredChild = {large: "changed", later};
    const restoredInput = kind === "Map" ? new Map<unknown, unknown>([["first", 99], ["child", restoredChild], ["deleted", 2]]) : new Set<unknown>([99, restoredChild, 2]);
    const cursor = restoredInput instanceof Map ? restoredInput.entries() : restoredInput.values();
    cursor.next(); cursor.next();
    if (restoredInput instanceof Map) restoredInput.delete("first"); else restoredInput.delete(99);
    Object.defineProperty(later, "then", {configurable: true, get() {
      mutations++;
      Reflect.deleteProperty(later, "then");
      if (restoredInput instanceof Map) {restoredInput.delete("deleted");restoredInput.set("added", 9);}
      else {restoredInput.delete(2);restoredInput.add(9);}
      return undefined;
    }});
    const resumed = run(source, {snapshot, budget: new Budget({stringLength: cycle === 0 ? 128 : 1024}), hostInputIdentity: {
      id: value => value === restoredInput ? "input" : value === restoredChild ? "child" : value === later ? "later" : "cursor",
      resolve: id => id === "input" ? restoredInput : id === "child" ? restoredChild : id === "later" ? later : cursor
    }});
    if (cycle === 0) {
      await expect(resumed).rejects.toMatchObject({budget: "stringLength"});
      snapshot = JSON.parse(await dump(resumed, {onFailure: "checkpoint"}));
    } else expect(await resumed).toMatchObject({ok: true, returnValue: [0, 7, 9]});
  }
  expect(mutations).toBe(1);
});

it.each(["key", "value"])("retains a Map's pending %s conversion", async phase => {
  const key = {before: 7, large: phase === "key" ? "x".repeat(256) : "ok"};
  const value = phase === "value" ? "x".repeat(256) : "ok";
  const input = new Map([[key, value]]);
  const first = run('return [...input].map(([key,value])=>[key.before,key.large.length,value.length])', {
    bindings: {input}, budget: new Budget({stringLength: 128}), hostInputIdentity: {
      id: object => object === input ? "input" : object === key ? "key" : "cursor", resolve: () => input
    }
  });
  await expect(first).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(first, {onFailure: "checkpoint"}));
  const newKey = {before: 99, large: "changed"};
  const newInput = new Map([[newKey, "changed"]]);
  const cursor = newInput.entries(); cursor.next();
  expect(await run('return [...input].map(([key,value])=>[key.before,key.large.length,value.length])', {snapshot, hostInputIdentity: {
    id: object => object === newInput ? "input" : object === newKey ? "key" : "cursor",
    resolve: id => id === "input" ? newInput : id === "key" ? newKey : cursor
  }})).toMatchObject({ok: true, returnValue: [[7, phase === "key" ? 256 : 2, phase === "value" ? 256 : 2]]});
});

it.each(["Map", "Set"])("retains native %s property metadata before its cursor advances", async kind => {
  const child = {before: 7, large: "x".repeat(256)};
  const input = kind === "Map" ? new Map([[1, 2]]) : new Set([2]);
  Object.defineProperty(input, "data", {value: child, enumerable: false, writable: false, configurable: false});
  Object.preventExtensions(input);
  const source = 'const d=Object.getOwnPropertyDescriptor(input,"data");return [d.value.before,d.writable,d.enumerable,d.configurable,Object.isExtensible(input),input.size]';
  const first = run(source, {bindings: {input}, budget: new Budget({stringLength: 128}), hostInputIdentity: {
    id: value => value === input ? "input" : value === child ? "child" : "cursor", resolve: () => input
  }});
  await expect(first).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(first, {onFailure: "checkpoint"}));
  const newInput = kind === "Map" ? new Map([[1, 2]]) : new Set([2]);
  const newChild = {before: 99, large: "changed"};
  Object.defineProperty(newInput, "data", {value: newChild});
  Object.preventExtensions(newInput);
  const cursor = newInput instanceof Map ? newInput.entries() : newInput.values();
  expect(await run(source, {snapshot, hostInputIdentity: {
    id: value => value === newInput ? "input" : value === newChild ? "child" : "cursor",
    resolve: id => id === "input" ? newInput : id === "child" ? newChild : cursor
  }})).toMatchObject({ok: true, returnValue: [7, false, false, false, false, 1]});
});

it("restores nested collection cursors and cycles without replacing copied identities", async () => {
  const child = {before: 7, large: "x".repeat(256)};
  const input = new Map<string, unknown>();
  const nested = new Set([input, child]);
  input.set("nested", nested);
  const mapCursorPrototype = Object.getPrototypeOf(input.entries());
  const source = 'const values=[...input.get("nested")];return [values[0]===input,values[1].before]';
  const first = run(source, {bindings: {input}, budget: new Budget({stringLength: 128}), hostInputIdentity: {
    id: value => value === input ? "input" : value === nested ? "nested" : value === child ? "child"
      : Object.getPrototypeOf(value) === mapCursorPrototype ? "map-cursor" : "set-cursor",
    resolve: () => input
  }});
  await expect(first).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(first, {onFailure: "checkpoint"}));
  const newChild = {before: 99, large: "changed"};
  const newInput = new Map<string, unknown>();
  const newNested = new Set([newInput, newChild]);
  newInput.set("nested", newNested);
  const mapCursor = newInput.entries(); mapCursor.next();
  const setCursor = newNested.values(); setCursor.next(); setCursor.next();
  expect(await run(source, {snapshot, hostInputIdentity: {
    id: value => value === newInput ? "input" : value === newNested ? "nested" : value === newChild ? "child" : value === mapCursor ? "map-cursor" : "set-cursor",
    resolve: id => id === "input" ? newInput : id === "nested" ? newNested : id === "child" ? newChild : id === "map-cursor" ? mapCursor : setCursor
  }})).toMatchObject({ok: true, returnValue: [true, 7]});
});
