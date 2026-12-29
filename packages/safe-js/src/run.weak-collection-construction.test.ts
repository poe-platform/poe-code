import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each(["WeakMap", "WeakSet"].flatMap(kind =>
  ["prototype", "adder", "iterator-get", "iterator-call", "next-get", "next", "done", "value",
    ...(kind === "WeakMap" ? ["key", "entry-value"] : []), "call", "return-get", "return-call"]
    .map(phase => ({kind, phase}))))("preserves $kind construction at $phase", async ({kind, phase}) => {
  const method = kind === "WeakMap" ? "set" : "add";
  const closing = phase.startsWith("return-");
  const source = `
    const events=[], key={}, failure={};
    function step(label) { events.push(label); if(label===${JSON.stringify(phase)}) mark(); }
    const prototype=Object.create(${kind}.prototype);
    Object.defineProperty(prototype, ${JSON.stringify(method)}, {configurable:true,get(){
      step("adder"); delete prototype.${method};
      return function(...args) { step("call"); ${closing ? "throw failure;" : `return ${kind}.prototype.${method}.apply(this,args);`} };
    }});
    const target=new Proxy(function(){},{get(t,k,r){
      if(k==="prototype"){step("prototype");return prototype;} return Reflect.get(t,k,r);
    }});
    const entry=${kind === "WeakMap" ? '{get 0(){step("key");return key},get 1(){step("entry-value");return 9}}' : "key"};
    let index=0;
    const source={get [Symbol.iterator](){step("iterator-get");return function(){
      step("iterator-call");return {
        get next(){step("next-get");return function(){
          if(index++)return {done:true}; step("next");return {
            get done(){step("done");return false},get value(){step("value");return entry}
          };
        }},
        get return(){step("return-get");return function(){step("return-call");return {}}}
      };
    }}};
    let result;
    try {const value=Reflect.construct(${kind},[source],target);result=value.has(key);}
    catch(error){result=error===failure;}
    return [result,events];
  `;
  const expected = [true, ["prototype", "adder", "iterator-get", "iterator-call", "next-get", "next", "done", "value",
    ...(kind === "WeakMap" ? ["key", "entry-value"] : []), "call", ...(closing ? ["return-get", "return-call"] : [])]];
  const entered = Promise.withResolvers<void>();
  const original = run(source, {bindings: {mark: () => entered.resolve()}});
  try {
    await entered.promise;
    await original.pause();
    const snapshot = JSON.parse(await dump(original));
    for (let cycle = 0; cycle < 2; cycle++) {
      const mark = vi.fn();
      expect(await run(source, {snapshot, bindings: {mark}})).toMatchObject({ok: true, returnValue: expected});
      expect(mark).not.toHaveBeenCalled();
    }
  } finally {
    original.resume();
    expect(await original).toMatchObject({ok: true, returnValue: expected});
  }
});

it.each(["WeakMap", "WeakSet"])("resumes %s construction inside its overridden adder", async kind => {
  const method = kind === "WeakMap" ? "set" : "add";
  const source = `
    const a={},b={};
    class Collection extends ${kind} {
      ${method}(...args) { mark(); return super.${method}(...args); }
    }
    const collection = new Collection(${kind === "WeakMap" ? "[[a,1],[b,2]]" : "[a,b]"});
    return [collection.has(a), collection.has(b)];
  `;
  const entered = Promise.withResolvers<void>();
  const original = run(source, {bindings: {mark: () => entered.resolve()}});
  try {
    await entered.promise;
    await original.pause();
    const snapshot = JSON.parse(await dump(original));
    expect(snapshot.execution).toBeDefined();
    for (let cycle = 0; cycle < 2; cycle++) {
      const mark = vi.fn();
      expect(await run(source, {snapshot, bindings: {mark}})).toMatchObject({ok: true, returnValue: [true, true]});
      expect(mark).toHaveBeenCalledOnce();
    }
  } finally {
    original.resume();
    expect(await original).toMatchObject({ok: true, returnValue: [true, true]});
  }
});

it.each(["WeakMap", "WeakSet"])("makes progress through %s construction with fresh step budgets", async kind => {
  const method = kind === "WeakMap" ? "set" : "add";
  const source = `
    const a={},b={}; let count=0;
    class Collection extends ${kind} {
      ${method}(...args) { mark(); for(let i=0;i<10;i++)count++;return super.${method}(...args); }
    }
    const collection = new Collection(${kind === "WeakMap" ? "[[a,1],[b,2]]" : "[a,b]"});
    return [count,collection.has(a),collection.has(b)];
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
  expect(result).toMatchObject({ok: true, returnValue: [20,true,true]});
  expect(mark).toHaveBeenCalledTimes(2);
});
