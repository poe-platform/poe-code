import {expect, it, vi} from "vitest";
import {createRealm} from "./realm.js";
import {dump, dumpCurrent} from "./dump.js";
import {Budget} from "./interp/budget.js";
import {defineExtension} from "./extensions.js";
import {run} from "./run.js";
import {SnapshotNotReadyError} from "./snapshot/not-ready.js";

it("restores persistent realm bindings and closures without rerunning earlier scripts", async () => {
  const log = vi.fn();
  let realm = createRealm({classicScripts: true, sink: {log, error: vi.fn()}});
  try {
    expect(await realm.evaluate(`console.log("initialized");
      let count=1; const shared={value:7}; globalThis.alias=shared;
      function read(){return [count,shared.value,shared===alias]}
      class Box {#value=3; read(){return this.#value}}
      globalThis.box=new Box(); void 0;`)).toMatchObject({ok: true});
    for (let cycle=0;cycle<2;cycle++) {
      const snapshot = JSON.parse(await dump(realm));
      await realm.close();
      realm = createRealm({snapshot, sink: {log, error: vi.fn()}});
      expect(await realm.evaluate(`count++; shared.value++;
        [read(),box.read(),box instanceof Box,Object.getPrototypeOf(alias)===Object.prototype];`))
        .toMatchObject({ok: true, returnValue: [[cycle+2,cycle+8,true],3,true,true]});
    }
    expect(log).toHaveBeenCalledExactlyOnceWith("initialized");
  } finally {await realm.close();}
});

it("preserves global declaration restrictions after realm restoration", async () => {
  const original = createRealm({classicScripts: true});
  let snapshot;
  try {
    expect(await original.evaluate("var fixed=1; globalThis.configurable=2; let lexical=3;"))
      .toMatchObject({ok: true});
    snapshot = JSON.parse(await dump(original));
  } finally {await original.close();}
  const restored = createRealm({snapshot});
  try {
    expect(await restored.evaluate("let configurable=4; [fixed,configurable,lexical];"))
      .toMatchObject({ok: true, returnValue: [1,4,3]});
    await expect(restored.evaluate("let fixed;")).rejects.toMatchObject({name: "SyntaxError"});
  } finally {await restored.close();}
});

it.each([false, true])("preserves intrinsic mutations and random state (classicScripts: %s)", async classicScripts => {
  const budget = new Budget();
  const original = createRealm({classicScripts, randomSeed: 17, budget});
  let restored;
  try {
    expect(await original.evaluate(`Object.prototype.saved=42;
      globalThis.saved={}; globalThis.rand=Math.random(); void 0;`)).toMatchObject({ok: true});
    const snapshot = JSON.parse(await dump(original));
    const source = `${classicScripts ? "" : "return "}JSON.stringify([saved.saved,({}).saved,Object.getPrototypeOf(saved)===Object.prototype,rand,Math.random()]);`;
    const expected = await original.evaluate(source);
    restored = createRealm({snapshot});
    expect(await restored.evaluate(source)).toMatchObject({ok: true, returnValue: expected.ok ? expected.returnValue : undefined});
  } finally {
    await original.close();
    await restored?.close();
  }
  expect(budget.currentDataSize).toBe(0);
});

it("restores module instances and live bindings without evaluating their source again", async () => {
  const log = vi.fn();
  const resolver = vi.fn(() => ({id: "counter", source: `console.log("module-init");
    export let count=0; export function increment(){return ++count}` }));
  let realm = createRealm({sourceResolver: resolver, sink: {log, error: vi.fn()}});
  try {
    expect(await realm.evaluate(`import {increment} from "counter"; export const result=increment();`,
      {filename: "first", sourceType: "module"})).toMatchObject({ok: true, returnValue: {result: 1}});
    for (let cycle=0;cycle<2;cycle++) {
      const snapshot = JSON.parse(await dump(realm));
      await realm.close();
      realm = createRealm({snapshot, sourceResolver: resolver, sink: {log, error: vi.fn()}});
      expect(await realm.evaluate(`import {increment,count} from "counter"; increment(); export const result=count;`,
        {filename: `next-${cycle}`, sourceType: "module"})).toMatchObject({ok: true, returnValue: {result: cycle+2}});
    }
    expect(log).toHaveBeenCalledExactlyOnceWith("module-init");
  } finally {await realm.close();}
});

it("restores an unused realm and releases its budget on close", async () => {
  const original = createRealm();
  const snapshot = JSON.parse(await dump(original));
  await original.close();
  const budget = new Budget();
  const restored = createRealm({snapshot, budget});
  try {
    expect(await restored.evaluate("return Array.isArray([])")).toMatchObject({ok: true, returnValue: true});
  } finally {await restored.close();}
  expect(budget.currentDataSize).toBe(0);
});

it("resumes saved guest promises and generators during a later evaluation", async () => {
  let realm = createRealm({classicScripts: true});
  try {
    expect(await realm.evaluate(`let resolve; const pending=new Promise(r=>resolve=r);
      let count=0; const result=(async()=>{count++; await pending; return ++count})();
      function* values(){yield ++count; yield ++count} const iterator=values();
      iterator.next().value;`)).toMatchObject({ok: true, returnValue: 2});
    const snapshot = JSON.parse(await dump(realm));
    await realm.close();
    realm = createRealm({snapshot});
    expect(await realm.evaluate("resolve(); void 0;")).toMatchObject({ok: true});
    expect(await realm.evaluate("[count, iterator.next().value, count]")).toMatchObject({ok: true, returnValue: [3,4,4]});
    const again = JSON.parse(await dump(realm));
    await realm.close();
    realm = createRealm({snapshot: again});
    expect(await realm.evaluate("[count, iterator.next().done]")).toMatchObject({ok: true, returnValue: [4,true]});
  } finally {await realm.close();}
});

it("keeps saved string compilation policy and reports recoverable script errors", async () => {
  const original = createRealm({classicScripts: true, classicScriptErrors: "report", stringCompilation: "deny"});
  const snapshot = JSON.parse(await dump(original));
  await original.close();
  const restored = createRealm({snapshot});
  try {
    expect(restored.stringCompilation).toBe("deny");
    expect(restored.classicScriptErrors).toBe("report");
    expect(await restored.evaluate('eval("1")')).toMatchObject({ok: false, recoverable: true});
    expect(await restored.evaluate("42")).toMatchObject({ok: true, returnValue: 42});
  } finally {await restored.close();}
});

it("activates saved atomic waits when a restored realm is dumped before its next evaluation", async () => {
  let realm = createRealm({classicScripts: true});
  try {
    expect(await realm.evaluate(`const view=new Int32Array(new SharedArrayBuffer(4));
      const waiter=Atomics.waitAsync(view,0,0); let outcome;
      waiter.value.then(value=>outcome=value); void 0;`)).toMatchObject({ok: true});
    const snapshot = JSON.parse(await dump(realm));
    await realm.close();
    realm = createRealm({snapshot});
    const again = JSON.parse(await dump(realm));
    await realm.close();
    realm = createRealm({snapshot: again});
    const resumed = await realm.evaluate("Atomics.notify(view,0); waiter.value;");
    expect(resumed.ok).toBe(true);
    if (!resumed.ok) throw new Error("Atomic wait evaluation failed");
    expect(await resumed.returnValue).toBe("ok");
    expect(await realm.evaluate("outcome")).toMatchObject({ok: true, returnValue: "ok"});
  } finally {await realm.close();}
});

it("preserves a failed dynamic import after restoring a classic realm", async () => {
  const sourceResolver = () => ({id: "bad", source: 'throw new Error("boom");'});
  let realm = createRealm({classicScripts: true, sourceResolver});
  try {
    const first = await realm.evaluate('import("bad").then(()=>"ok",e=>e.message)');
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error("Dynamic import evaluation failed");
    expect(await first.returnValue).toBe("boom");
    const snapshot = JSON.parse(await dump(realm));
    await realm.close();
    realm = createRealm({snapshot, sourceResolver});
    const second = await realm.evaluate('import("bad").then(()=>"ok",e=>e.message)');
    expect(second.ok).toBe(true);
    if (!second.ok) throw new Error("Dynamic import evaluation failed");
    expect(await second.returnValue).toBe("boom");
  } finally {await realm.close();}
});

it("closes a realm when restoration fails during dump", async () => {
  const original = createRealm();
  const snapshot = JSON.parse(await dump(original));
  await original.close();
  snapshot.sourceHash = "bad";
  const budget = new Budget();
  const restored = createRealm({snapshot, budget});
  try {
    const failure = await dump(restored).catch(reason => reason);
    expect(failure).toBeInstanceOf(Error);
    await expect(restored.evaluate("return 1")).rejects.toBe(failure);
    expect(budget.currentDataSize).toBe(0);
  } finally {await restored.close();}
});

it("admits new caller bindings on restore without discarding saved bindings", async () => {
  const original = createRealm({classicScripts: true, bindings: {x: 123}});
  const snapshot = JSON.parse(await dump(original));
  await original.close();
  const restored = createRealm({snapshot, bindings: {z: 999}});
  try {
    expect(await restored.evaluate("[x,z]")).toMatchObject({ok: true, returnValue: [123,999]});
  } finally {await restored.close();}
});

it("rejects extension globals that conflict with restored builtins", async () => {
  const original = createRealm();
  const snapshot = JSON.parse(await dump(original));
  await original.close();
  const extension = defineExtension({manifest: {version: 1, name: "conflict", globals: ["Math"]}, setup: () => ({globals: {Math: 7}})});
  const restored = createRealm({snapshot, extensions: [extension]});
  try {
    await expect(restored.evaluate("return Math")).rejects.toThrow("Conflicting global 'Math'");
  } finally {await restored.close();}
});

it.each([false, true])("rejects changing the saved classicScripts mode from %s", async classicScripts => {
  const original = createRealm({classicScripts});
  const snapshot = JSON.parse(await dump(original));
  await original.close();
  expect(() => createRealm({snapshot, classicScripts: !classicScripts})).toThrow("classicScripts");
});

it("restores module request accounting before the first new evaluation", async () => {
  const budget = new Budget();
  let realm = createRealm({budget, sourceResolver: specifier => ({id: specifier, source: "export const x=1"})});
  try {
    expect(await realm.evaluate("import 'a'; import 'b';", {filename: "entry", sourceType: "module"})).toMatchObject({ok: true});
    const expected = budget.currentDataSize;
    const snapshot = JSON.parse(await dump(realm));
    await realm.close();
    realm = createRealm({snapshot, budget});
    expect(realm.sourceModuleStatus().preparedModules).toBe(3);
    await dump(realm);
    expect(budget.currentDataSize).toBe(expected);
    expect(await realm.evaluate("return 7")).toMatchObject({ok: true, returnValue: 7});
    expect(budget.currentDataSize).toBe(expected);
  } finally {await realm.close();}
});

it("reuses restored host module namespaces when evaluating new imports", async () => {
  const modules = {counter: {read: () => 7}};
  let realm = createRealm({modules});
  try {
    expect(await realm.evaluate('import {read} from "counter"; const saved=read; return read();'))
      .toMatchObject({ok: true, returnValue: 7});
    const snapshot = JSON.parse(await dump(realm));
    await realm.close();
    realm = createRealm({snapshot, modules});
    expect(await realm.evaluate('import {read} from "counter"; return [read===saved,read()];'))
      .toMatchObject({ok: true, returnValue: [true,7]});
  } finally {await realm.close();}
});

it.each([undefined, "after-prefix"] as const)("keeps restored module callbacks owned by their realm (%s)", async callbackScheduling => {
  let callback: unknown;
  const modules = {host: {capture: (value: unknown) => {callback = value;}}};
  let realm = createRealm({modules, callbackScheduling});
  try {
    expect(await realm.evaluate('import {capture} from "host"; let count=0;'))
      .toMatchObject({ok: true});
    for (let cycle=0; cycle<2; cycle++) {
      const snapshot = JSON.parse(await dump(realm));
      await realm.close();
      realm = createRealm({snapshot, modules});
      expect(await realm.evaluate('capture(() => ++count);'))
        .toMatchObject({ok: true});
      expect(await realm.invokeCallback(callback)).toBe(cycle+1);
      realm.releaseCallback(callback);
      await expect(realm.invokeCallback(callback)).rejects.toThrow(/revoked/);
    }
  } finally {await realm.close();}
});

it("continues the saved clock with a newly supplied clock instance", async () => {
  let next = 1000;
  const firstClock = {now: () => next++, snapshot: () => ({next})};
  let realm = createRealm({clock: firstClock});
  try {
    expect(await realm.evaluate("return Date.now();")).toMatchObject({ok: true, returnValue: 1000});
    const snapshot = JSON.parse(await dump(realm));
    await realm.close();
    let restoredNext = 0;
    const restore = vi.fn((saved: {next: number}) => {restoredNext = saved.next;});
    realm = createRealm({snapshot, clock: {now: () => restoredNext++, snapshot: () => ({next: restoredNext}), restore}});
    expect(await realm.evaluate("return Date.now();")).toMatchObject({ok: true, returnValue: 1001});
    expect(restore).toHaveBeenCalledExactlyOnceWith({next: 1001});
  } finally {await realm.close();}
});

it("rejects using a persistent realm snapshot as an empty run", async () => {
  const realm = createRealm();
  try {
    const snapshot = JSON.parse(await dump(realm));
    await expect(run("", {snapshot})).rejects.toThrow("createRealm");
  } finally {await realm.close();}
});

it("owns the realm while dumping and allows evaluation afterward", async () => {
  const realm = createRealm();
  try {
    const checkpoint = dumpCurrent(realm);
    await expect(realm.evaluate("return 1")).rejects.toMatchObject({code: "reentry"});
    expect(JSON.parse(await checkpoint).realm.classicScripts).toBe(false);
    expect(await realm.evaluate("return 2")).toMatchObject({ok: true, returnValue: 2});
  } finally {await realm.close();}
  await expect(dump(realm)).rejects.toThrow("closed");
});

it("rejects a dump during an evaluation without cancelling that evaluation", async () => {
  let finish!: () => void;
  let started!: () => void;
  const ready = new Promise<void>(resolve => {started=resolve;});
  const realm = createRealm({bindings: {wait: () => {started(); return new Promise<void>(resolve => {finish=resolve;});}}});
  const execution = realm.evaluate("await wait(); return 7;");
  try {
    await ready;
    await expect(dump(realm)).rejects.toBeInstanceOf(SnapshotNotReadyError);
    finish();
    expect(await execution).toMatchObject({ok: true, returnValue: 7});
  } finally {finish?.(); await execution; await realm.close();}
});

it.each(["var saved=2;", "globalThis.saved=2;"])("rejects a restored caller binding over %s", async source => {
  const original = createRealm({classicScripts: true});
  expect(await original.evaluate(source)).toMatchObject({ok: true});
  const snapshot = JSON.parse(await dump(original));
  await original.close();
  const restored = createRealm({snapshot, bindings: {saved: 99}});
  try {
    await expect(restored.evaluate("saved")).rejects.toThrow("Conflicting restored binding 'saved'");
  } finally {await restored.close();}
});

it("releases restoration resources when the first module-status query fails", async () => {
  const original = createRealm({bindings: {saved: 2}});
  const snapshot = JSON.parse(await dump(original));
  await original.close();
  const budget = new Budget();
  const restored = createRealm({snapshot, bindings: {saved: 99}, budget});
  try {
    expect(() => restored.sourceModuleStatus()).toThrow("Conflicting restored binding 'saved'");
    await Promise.resolve();
    expect(budget.currentDataSize).toBe(0);
  } finally {await restored.close();}
});

it("rejects an undefined caller binding that conflicts with a saved global accessor", async () => {
  const original = createRealm({classicScripts: true});
  expect(await original.evaluate('Object.defineProperty(globalThis,"saved",{get(){return 1},configurable:true}); void 0;'))
    .toMatchObject({ok: true});
  const snapshot = JSON.parse(await dump(original));
  await original.close();
  const restored = createRealm({snapshot, bindings: {saved: undefined}});
  try {
    await expect(restored.evaluate("saved")).rejects.toThrow("Conflicting restored binding 'saved'");
  } finally {await restored.close();}
});
