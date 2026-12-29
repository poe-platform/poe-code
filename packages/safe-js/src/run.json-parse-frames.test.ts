import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each(["conversion", "reviver"])("captures JSON.parse during %s without repeating completed hooks", async stage => {
  const source = `const log = [];
    const input = {toString() {log.push('conversion'); mark('conversion'); return '[1,2]';}};
    const value = JSON.parse(input, (key, value, context) => {
      log.push([key, context.source]); mark('reviver'); return value;
    }); return [value, log];`;
  const expected = [[1,2], ["conversion", ["0", "1"], ["1", "2"], ["", undefined]]];
  const entered = Promise.withResolvers<void>();
  const mark = vi.fn((label: string) => {if (label === stage) entered.resolve();});
  const original = run(source, {bindings: {mark}});
  try {
    await entered.promise;
    await original.pause();
    const snapshot = JSON.parse(await dump(original));
    const remaining = ["conversion", "reviver", "reviver", "reviver"].slice(mark.mock.calls.length);
    for (let cycle=0; cycle<2; cycle++) {
      const restoredMark = vi.fn();
      expect(await run(source, {snapshot, bindings: {mark: restoredMark}})).toMatchObject({ok: true, returnValue: expected});
      expect(restoredMark.mock.calls.flat()).toEqual(remaining);
    }
  } finally {original.resume(); expect(await original).toMatchObject({ok: true, returnValue: expected});}
});

it("continues JSON.parse revivers through fresh budget slices", async () => {
  const source = `let total = 0;
    const value = JSON.parse('[1,2]', (key, value) => {
      effect(key); for(let i=0; i<6; i++) total++; return value;
    }); return [value, total];`;
  const effect = vi.fn();
  let snapshot: RunSnapshot | undefined;
  let result;
  for (let slice=0; slice<40; slice++) {
    const execution = run(source, {snapshot, bindings: {effect}, budget: new Budget({maxSteps: 35})});
    try {result = await execution; break;}
    catch(error) {expect(error).toMatchObject({code: "budgetExceeded", budget: "steps"});}
    snapshot = JSON.parse(await dump(execution, {onFailure: "checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok: true, returnValue: [[1,2], 18]});
  expect(effect.mock.calls).toEqual([["0"], ["1"], [""]]);
});

it.each(["keys", "descriptor", "get", "define", "delete", "length-get", "length-number", "typed-value"])(
  "restores a JSON reviver at the inserted object's %s hook", async stage => {
    const array = stage.startsWith("length");
    const typed = stage === "typed-value";
    const remove = stage === "delete";
    const source = `const events = []; function hit(label) {events.push(label); mark(label);}
      const target = ${typed ? "new Uint8Array([1])" : array ? "[1]" : "{x:1}"};
      const inserted = ${typed ? "target" : `new Proxy(target, {
        ownKeys(t) {hit('keys'); return Reflect.ownKeys(t);},
        getOwnPropertyDescriptor(t,k) {hit('descriptor'); return Reflect.getOwnPropertyDescriptor(t,k);},
        get(t,k) {if(k==='length') {hit('length-get'); return {valueOf(){hit('length-number');return 1;}};}
          hit('get'); return Reflect.get(t,k);},
        defineProperty(t,k,d) {hit('define'); return Reflect.defineProperty(t,k,d);},
        deleteProperty(t,k) {hit('delete'); return Reflect.deleteProperty(t,k);}
      })`};
      const result = JSON.parse('["seed",null]', function(key,value,context) {
        if(value==='seed')this[1]=inserted;
        if(this===inserted) {hit('reviver'); if(Object.hasOwn(context,'source'))throw new Error('unexpected source');
          return ${remove ? "undefined" : typed ? "{valueOf(){hit('typed-value');return 2;}}" : "2"};}
        return value;
      }); return [events, result[1]===inserted, ${remove ? "Object.hasOwn(target,'x')" : typed || array ? "target[0]" : "target.x"}];`;
    const events = typed ? ["reviver", "typed-value"] : array ? ["length-get", "length-number", "get", "reviver", "define"]
      : ["keys", "descriptor", "get", "reviver", remove ? "delete" : "define"];
    const expected = [events, true, remove ? false : 2];
    const entered = Promise.withResolvers<void>();
    const mark = vi.fn((label: string) => {if (label === stage) entered.resolve();});
    const original = run(source, {bindings: {mark}});
    try {
      await entered.promise;
      await original.pause();
      const snapshot = JSON.parse(await dump(original));
      for(let cycle=0;cycle<2;cycle++) {
        const restoredMark = vi.fn();
        expect(await run(source, {snapshot, bindings: {mark: restoredMark}})).toMatchObject({ok: true, returnValue: expected});
        expect(restoredMark.mock.calls.flat()).toEqual(events.slice(mark.mock.calls.length));
      }
    } finally {original.resume(); expect(await original).toMatchObject({ok: true, returnValue: expected});}
  }
);

it.each([false, true])("continues JSON text admission and nested parsing with a small budget (reviver: %s)", async revive => {
  const source = `return JSON.parse('{"a":[1,{"b":2}],"a":[3,4],"__proto__":5}'${revive ? ", (key,value)=>value" : ""});`;
  let snapshot: RunSnapshot | undefined;
  let result;
  for(let slice=0;slice<60;slice++) {
    const execution = run(source, {snapshot, budget: new Budget({maxSteps: 10})});
    try {result = await execution; break;}
    catch(error) {expect(error).toMatchObject({code: "budgetExceeded", budget: "steps"});}
    snapshot = JSON.parse(await dump(execution, {onFailure: "checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok: true, returnValue: JSON.parse('{"a":[3,4],"__proto__":5}')});
});

it("restores nested JSON.parse and preserves an abrupt reviver's thrown identity", async () => {
  const source = `const failure = {};let count = 0;
    try {JSON.parse('[1,2]', function(key,value) {
      if(key==='0')JSON.parse('[3]', function(innerKey,innerValue) {
        if(innerKey==='0'){count++;mark();throw failure;} return innerValue;
      });return value;
    });}catch(error){return [error===failure,count];}`;
  const entered = Promise.withResolvers<void>();
  const original = run(source, {bindings: {mark: () => entered.resolve()}});
  try {
    await entered.promise;await original.pause();
    const snapshot = JSON.parse(await dump(original));
    const mark = vi.fn();
    expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:[true,1]});
    expect(mark).not.toHaveBeenCalled();
  } finally {original.resume();expect(await original).toMatchObject({ok:true,returnValue:[true,1]});}
});

it.each([false,true].flatMap(revive=>[
  {text:"1",depth:1}, {text:"[1]",depth:2}, {text:"[[1]]",depth:3}
].map(row=>({...row,revive,depth:row.depth+Number(revive)}))))("preserves JSON.parse's call-depth boundary for $text (reviver: $revive)",async({text,depth,revive})=>{
  expect(await run(`return JSON.parse('${text}'${revive ? ", (key,value)=>value" : ""});`,{budget:new Budget({maxCallDepth:depth})})).toMatchObject({ok:true,returnValue:JSON.parse(text)});
});

it.each([false,true])("preserves the JSON parse call-depth boundary across one-step restores (reviver: %s)",async revive=>{
  const source=`return JSON.parse('${revive ? "[1]" : "[[1]]"}'${revive ? ", (key,value)=>value" : ""});`;
  let snapshot:RunSnapshot|undefined;let result;
  for(let slice=0;slice<80;slice++){
    const execution=run(source,{snapshot,budget:new Budget({maxSteps:1,maxCallDepth:3})});
    try{result=await execution;break;}
    catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:revive ? [1] : [[1]]});
});
