import {expect, it, vi} from "vitest";
import {Budget, declareHostOperation, dump, run, type RunSnapshot} from "./index.js";
import {restore} from "./restore.js";

it.each([false, true])(
  "retains object spread at key admission (extension=%s)", async extension => {
    const source = `let traps=0,lengths=0,conversions=0,reads=0;
      const keys={get length(){lengths++;return {valueOf(){conversions++;converted();return 4;}};},
        get 0(){reads++;return 'a';},get 1(){reads++;return 'b';},get 2(){reads++;return 'c';},get 3(){reads++;return 'd';}};
      const proxy=new Proxy({a:1,b:2,c:3,d:4},{ownKeys(){traps++;entered();return keys;}});
      const result=Object.keys({...proxy});return {keys:result.join(','),traps,lengths,conversions,reads};`;
    const entered = vi.fn(), converted = vi.fn();
    let snapshot: RunSnapshot | undefined;
    for (let cycle = 0; cycle < 2; cycle++) {
      const execution = run(source, {snapshot, extensions: extension ? [] : undefined,
        budget: new Budget({arrayLength: 3}), bindings: {entered, converted}});
      await expect(execution).rejects.toMatchObject({code: "budgetExceeded", budget: "arrayLength", current: 4});
      expect(entered).toHaveBeenCalledOnce();
      expect(converted).toHaveBeenCalledOnce();
      snapshot = JSON.parse(await dump(execution, {onFailure: "checkpoint"}));
      expect(snapshot?.execution).toBeDefined();
    }
    expect(await run(source, {snapshot, extensions: extension ? [] : undefined,
      budget: new Budget({arrayLength: 16}), bindings: {entered, converted}})).toMatchObject({ok: true, returnValue: {
        keys: "a,b,c,d", traps: 1, lengths: 1, conversions: 1, reads: 4
      }});
    expect(entered).toHaveBeenCalledOnce();
    expect(converted).toHaveBeenCalledOnce();
  }
);

it.each([false, true])("retains successive spread getters and symbol aliases (extension=%s)", async extension => {
  const source = `prefix();let log='';const shared={},symbol=Symbol('s');
    const input={get a(){log+='a';mark(1);return shared;},get b(){log+='b';mark(2);delete input.c;input.extra=9;return shared;},c:3,[symbol]:shared};
    Object.defineProperty(input,'hidden',{value:8});
    Object.defineProperty(input,'__proto__',{value:shared,enumerable:true});
    const result={before:shared,...input,after:shared};
    return {log,alias:result.a===shared&&result.b===shared&&result[symbol]===shared&&result.before===shared&&result.after===shared,
      missing:!Object.hasOwn(result,'c')&&!Object.hasOwn(result,'extra')&&!Object.hasOwn(result,'hidden'),
      data:Object.hasOwn(result,'__proto__')&&result.__proto__===shared,prototype:Object.getPrototypeOf(result)===Object.prototype};`;
  const expected = {ok: true, returnValue: {log: "ab", alias: true, missing: true, data: true, prototype: true}};
  const prefix = vi.fn();
  let snapshot: RunSnapshot | undefined;
  for (const point of [1, 2]) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, extensions: extension ? [] : undefined, bindings: {
      prefix, mark: declareHostOperation((n: number) => {
        if (n < point) throw new Error("Repeated spread getter");
        if (n === point) entered.resolve();
      }, "re-issue")
    }});
    await Promise.race([entered.promise, execution.then(() => {throw new Error("Missing spread checkpoint");})]);
    try {await execution.pause(); snapshot = JSON.parse(await dump(execution));}
    finally {execution.resume(); expect(await execution).toMatchObject(expected);}
  }
  expect(await run(source, {snapshot, extensions: extension ? [] : undefined,
    bindings: {prefix, mark: () => {throw new Error("Repeated spread getter");}}})).toMatchObject(expected);
  expect(prefix).toHaveBeenCalledOnce();
});

it.each([false, true])("retains spread phases through bounded execution (extension=%s)", async extension => {
  const source = `let log='';const shared={};
    function input(){log+='s';return new Proxy({get a(){log+='g';return shared;}},{
      ownKeys(t){log+='k';return Reflect.ownKeys(t);},getOwnPropertyDescriptor(t,k){log+='d';return Reflect.getOwnPropertyDescriptor(t,k);},
      get(t,k,r){log+='v';return Reflect.get(t,k,r);}});}
    const result={start:shared,...input(),end:shared};return {log,alias:result.a===result.start&&result.a===result.end};`;
  let snapshot: RunSnapshot | undefined, result;
  for (let slice = 0; slice < 160; slice++) {
    const execution = run(source, {snapshot, extensions: extension ? [] : undefined, budget: new Budget({maxSteps: 3})});
    try {result = await execution; break;}
    catch (error) {expect(error).toMatchObject({budget: "steps"});}
    snapshot = JSON.parse(await dump(execution, {onFailure: "checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok: true, returnValue: {log: "skdvg", alias: true}});
});

it("validates saved spread key positions and guest-call ownership", async () => {
  const source = "const input={get a(){mark();return 1;},b:2};return {...input};";
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await entered.promise;
  let snapshot: RunSnapshot;
  try {await execution.pause(); snapshot = JSON.parse(await dump(execution));}
  finally {execution.resume(); expect(await execution).toMatchObject({ok: true, returnValue: {a: 1, b: 2}});}
  for (const mutation of ["phase", "index", "duplicate", "key type", "source", "property", "call frame", "AST position"]) {
    const wire = structuredClone(snapshot);
    const owner = Object.values(wire.heap!).find((node: any) => Object.values(node.expressionStates ?? {}).some((entry: any) => entry.kind === "object-spread")) as any;
    const progress = Object.values(owner.expressionStates).find((entry: any) => entry.kind === "object-spread") as any;
    if (mutation === "phase") progress.phase = "finished";
    else if (mutation === "index") progress.index = progress.keys.length;
    else if (mutation === "duplicate") progress.keys[1] = progress.keys[0];
    else if (mutation === "key type") progress.keys[0] = 7;
    else if (mutation === "source") progress.value = null;
    else if (mutation === "property") delete progress.property;
    else if (mutation === "call frame") delete progress.call.frame;
    else {
      const id = Object.keys(owner.expressionStates).find(id => owner.expressionStates[id] === progress)!;
      const parent = Object.keys(owner.expressionStates).find(id => owner.expressionStates[id].kind === "object")!;
      delete owner.expressionStates[id];
      owner.expressionStates[parent] = progress;
    }
    expect(() => restore(wire, {source}), mutation).toThrow();
  }
});

it.each(["null", "undefined", "true", "17", "'ab'"])("preserves primitive spread source %s", async input => {
  expect(await run(`return {...${input}};`)).toMatchObject({ok: true, returnValue: input === "'ab'" ? {0: "a", 1: "b"} : {}});
});

it("preserves abrupt getter completion after a checkpoint", async () => {
  const source = `let log='';const reason={};try {
    const result={...{get a(){log+='a';return 1;},get b(){log+='b';mark();throw reason;},get c(){log+='unexpected';return 3;}}};
  }catch(error){return {same:error===reason,log};}`;
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await entered.promise;
  let snapshot: RunSnapshot;
  const expected = {ok: true, returnValue: {same: true, log: "ab"}};
  try {await execution.pause(); snapshot = JSON.parse(await dump(execution));}
  finally {execution.resume(); expect(await execution).toMatchObject(expected);}
  expect(await run(source, {snapshot, bindings: {mark: () => {throw new Error("Repeated getter");}}})).toMatchObject(expected);
});

it("retains a completed source call before ordinary key admission", async () => {
  const source = `function source(){mark();return {a:1,b:2,c:3,d:4};}return {...source()};`;
  const mark = vi.fn();
  const execution = run(source, {budget: new Budget({arrayLength: 3}), bindings: {mark}});
  await expect(execution).rejects.toMatchObject({budget: "arrayLength", current: 4});
  const snapshot = JSON.parse(await dump(execution, {onFailure: "checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  for (let cycle = 0; cycle < 2; cycle++) expect(await run(source, {snapshot,
    budget: new Budget({arrayLength: 16}), bindings: {mark}})).toMatchObject({ok: true, returnValue: {a: 1, b: 2, c: 3, d: 4}});
  expect(mark).toHaveBeenCalledOnce();
});

it("retains distinct nested spreads and a null prototype", async () => {
  const source = `let calls=0;const shared={};const input={get a(){calls++;mark();return shared;}};
    const result={__proto__:null,...{...input},...{b:shared}};
    return {calls,alias:result.a===result.b,prototype:Object.getPrototypeOf(result)===null};`;
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await entered.promise;
  let snapshot: RunSnapshot;
  const expected = {ok: true, returnValue: {calls: 1, alias: true, prototype: true}};
  try {await execution.pause(); snapshot = JSON.parse(await dump(execution));}
  finally {execution.resume(); expect(await execution).toMatchObject(expected);}
  expect(await run(source, {snapshot, bindings: {mark: () => {throw new Error("Repeated nested spread");}}})).toMatchObject(expected);
});
