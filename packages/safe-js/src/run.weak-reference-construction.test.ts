import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each(["WeakRef", "FinalizationRegistry"])("resumes %s construction inside its prototype lookup", async kind => {
  const source = `
    const value = {};
    const target = new Proxy(function(){}, {get(t,k,r){
      if(k === "prototype") { mark(); return ${kind}.prototype; }
      return Reflect.get(t,k,r);
    }});
    const result = Reflect.construct(${kind}, [${kind === "WeakRef" ? "value" : "() => {}"}], target);
    return [result instanceof ${kind}, ${kind === "WeakRef" ? "result.deref() === value" : "result.unregister(value) === false"}];
  `;
  const entered = Promise.withResolvers<void>();
  const original = run(source, {bindings: {mark: () => entered.resolve()}});
  try {
    await entered.promise;
    await original.pause();
    const snapshot = JSON.parse(await dump(original));
    for (let cycle = 0; cycle < 2; cycle++) {
      const mark = vi.fn();
      expect(await run(source, {snapshot, bindings: {mark}})).toMatchObject({ok: true, returnValue: [true, true]});
      expect(mark).not.toHaveBeenCalled();
    }
  } finally {
    original.resume();
    expect(await original).toMatchObject({ok: true, returnValue: [true, true]});
  }
});

it.each(["WeakRef", "FinalizationRegistry"])("makes progress through %s construction with fresh budgets", async kind => {
  const source = `
    const value = {}; let count = 0;
    const target = new Proxy(function(){}, {get(t,k,r){
      if(k === "prototype") { mark(); for(let i=0;i<20;i++)count++; return ${kind}.prototype; }
      return Reflect.get(t,k,r);
    }});
    const result = Reflect.construct(${kind}, [${kind === "WeakRef" ? "value" : "() => {}"}], target);
    return [count, result instanceof ${kind}];
  `;
  const mark = vi.fn();
  let snapshot: RunSnapshot | undefined;
  let result;
  for (let slice = 0; slice < 40; slice++) {
    const execution = run(source, {snapshot, bindings: {mark}, budget: new Budget({maxSteps: 55})});
    try {result = await execution; break;}
    catch (error) {expect(error).toMatchObject({code: "budgetExceeded", budget: "steps"});}
    snapshot = JSON.parse(await dump(execution, {onFailure: "checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok: true, returnValue: [20,true]});
  expect(mark).toHaveBeenCalledOnce();
});

it.each(["WeakRef", "FinalizationRegistry"].flatMap(kind => ["delete", "revoke", "throw"].map(action => ({kind, action}))))(
  "retains $kind prototype lookup after $action across successive checkpoints", async ({kind, action}) => {
    const source = `
      const value = {}, failure = {}; let calls = 0;
      const handler = {get get() {
        calls++; delete handler.get; mark();
        return function(t,k,r) {
          if(k === "prototype") {
            calls++; ${action === "revoke" ? "revocable.revoke();" : ""} mark();
            ${action === "throw" ? "throw failure;" : `return ${kind}.prototype;`}
          }
          return Reflect.get(t,k,r);
        };
      }};
      const revocable = Proxy.revocable(function(){}, handler);
      try {
        const result = Reflect.construct(${kind}, [${kind === "WeakRef" ? "value" : "() => {}"}], revocable.proxy);
        return [calls, result instanceof ${kind}];
      } catch(error) { return [calls, error === failure]; }
    `;
    const entered = Promise.withResolvers<void>();
    const original = run(source, {bindings: {mark: () => entered.resolve()}});
    try {
      await entered.promise;
      await original.pause();
      const first = JSON.parse(await dump(original));
      const secondEntered = Promise.withResolvers<void>();
      const second = run(source, {snapshot: first, bindings: {mark: () => secondEntered.resolve()}});
      try {
        await secondEntered.promise;
        await second.pause();
        const snapshot = JSON.parse(await dump(second));
        const mark = vi.fn();
        expect(await run(source, {snapshot, bindings: {mark}})).toMatchObject({ok: true, returnValue: [2,true]});
        expect(mark).not.toHaveBeenCalled();
      } finally {
        second.resume();
        expect(await second).toMatchObject({ok: true, returnValue: [2,true]});
      }
    } finally {
      original.resume();
      expect(await original).toMatchObject({ok: true, returnValue: [2,true]});
    }
  }
);

it.each(["WeakRef", "FinalizationRegistry"])("validates %s arguments before looking up the prototype", async kind => {
  expect(await run(`
    let calls = 0;
    const target = new Proxy(function(){}, {get(){calls++; throw 0}});
    try { Reflect.construct(${kind}, [1], target); }
    catch(error) { return [error instanceof TypeError, calls]; }
  `)).toMatchObject({ok: true, returnValue: [true,0]});
});
