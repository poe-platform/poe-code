import {expect,it,vi} from "vitest";
import {callStringMethod} from "./interp/methods/string.js";
import {restore} from "./restore.js";
import {SnapshotValidationError} from "./snapshot/validation.js";
import {Budget,createRealm,declareHostOperation,dump,run} from "./index.js";

it.each(["startsWith","endsWith","includes","indexOf","lastIndexOf"])("resumes String.%s conversions and match lookup",async method=>{
  const checksMatch=method!=="indexOf"&&method!=="lastIndexOf";
  const source=`const log=[];return [String.prototype.${method}.call({toString(){log.push("receiver");mark(1);return "ababa"}},
    {get [Symbol.match](){log.push("match");mark(2);return false},
      get [Symbol.toPrimitive](){log.push("get");mark(3);return hint=>{log.push(hint);mark(4);return "ba"}}},
    {valueOf(){log.push("position");mark(5);return 3}}),log]`;
  const expected={ok:true,returnValue:[checksMatch?true:3,checksMatch?["receiver","match","get","string","position"]:["receiver","get","string","position"]]};let snapshot;
  for(const stop of checksMatch?[1,2,3,4,5]:[1,3,4,5]){
    const entered=Promise.withResolvers<void>();const task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated search conversion");if(n===stop)entered.resolve();
    },"re-issue")}});
    await entered.promise;
    try{await task.pause();snapshot=JSON.parse(await dump(task));
      if(stop===5)for(const key of ["search","text","phase"]){
        const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
        const frame=Object.values(heap).find(node=>node.kind==="reflection-frame"&&node.operation===`String.${method}`);
        const state=heap[frame.state.id].entries;
        if(key==="search")state.search=17;
        if(key==="text")state.text=false;
        if(key==="phase")state.phase="apply";
        expect(()=>restore(invalid,{source,bindings:{mark(){}}}),key).toThrow(SnapshotValidationError);
      }
    }
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated conversion")},"re-issue")}}))
    .toMatchObject(expected);
});

it.each(["startsWith","endsWith","includes","indexOf","lastIndexOf"])("advances String.%s through small step slices",async method=>{
  const source=`let calls=0;await 0;return ["ababa".${method}({toString(){calls++;return "ba"}},{valueOf(){calls++;return 3}}),calls]`;
  const expected={ok:true,returnValue:[method==="indexOf"||method==="lastIndexOf"?3:true,2]};
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<60;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  }
  expect(result).toMatchObject(expected);
});

it.each(["receiver","search"])("retains search %s at string admission",async kind=>{
  const value=`{toString(){mark();return 123456789012345678901234567890123456789012345678901234567890123456789n}}`;
  const source=kind==="receiver"?`return String.prototype.includes.call(${value},"9")`:`return "a".includes(${value})`;
  const mark=vi.fn();const task=run(source,{bindings:{mark},budget:new Budget({stringLength:64})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:kind==="receiver"});
  expect(mark).toHaveBeenCalledOnce();
});


it.each(["startsWith","endsWith","includes"])("rejects a restored truthy match lookup for %s before conversion",async method=>{
  const source=`const log=[];try{"abc".${method}({get [Symbol.match](){log.push("match");mark();return {}},
    toString(){log.push("search");return "b"}},{valueOf(){log.push("position");return 1}})}catch(e){return [e.name,log]}`;
  const expected={ok:true,returnValue:["TypeError",["match"]]};
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot;
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated match getter")},"re-issue")}})).toMatchObject(expected);
});

it("restores a proxy match lookup",async()=>{
  const source=`let calls=0;const search=new Proxy({toString(){return "b"}},{get(target,key){
    if(key===Symbol.match){calls++;mark();return false}return Reflect.get(target,key)}});return ["abc".includes(search),calls]`;
  const expected={ok:true,returnValue:[true,1]};
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot;
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated match trap")},"re-issue")}})).toMatchObject(expected);
});

it.each([
  {method:"lastIndexOf",position:"NaN",expected:3},{method:"lastIndexOf",position:"undefined",expected:3},
  {method:"lastIndexOf",position:"-Infinity",expected:-1},{method:"indexOf",position:"Infinity",expected:-1},
  {method:"indexOf",position:"-Infinity",expected:1},{method:"endsWith",position:"undefined",expected:false},
  {method:"endsWith",position:"Infinity",expected:true},{method:"startsWith",position:"-0",expected:false},
  {method:"includes",position:"2.9",expected:true},{method:"includes",position:"1n",expected:"TypeError"},
])("restores $method position conversion returning $position",async({method,position,expected})=>{
  const source=`try{return "ababa".${method}("ba",{valueOf(){mark();return ${position}}})}catch(e){return e.name}`;
  const result={ok:true,returnValue:expected};
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot;
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(result);}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated position")},"re-issue")}})).toMatchObject(result);
});

it("preserves synchronous primitive search calls",()=>{
  const budget=new Budget({stringLength:1});
  expect(callStringMethod("ababa","startsWith",["ab"],budget)).toBe(true);
  expect(callStringMethod("ababa","endsWith",["ba"],budget)).toBe(true);
  expect(callStringMethod("ababa","includes",["bab"],budget)).toBe(true);
  expect(callStringMethod("ababa","indexOf",["ba"],budget)).toBe(1);
  expect(callStringMethod("ababa","lastIndexOf",["ba",NaN],budget)).toBe(3);
  expect(()=>callStringMethod("ababa","startsWith",[Symbol()],budget)).toThrow(TypeError);
  expect(()=>callStringMethod("ababa","includes",["b",1n],budget)).toThrow(TypeError);
});

it("restores nested includes calls",async()=>{
  const source=`return String.prototype.includes.call({toString(){return "abc".includes({toString(){mark();return "b"}})}},"ru")`;
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot;
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:true});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated nested search")},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:true});
});

it("restores an aliased search method in a persistent realm",async()=>{
  const realm=createRealm({budget:new Budget({maxSteps:60})});let snapshot;
  try{
    await expect(realm.evaluate(`globalThis.calls=0;const original=String.prototype.startsWith;String.prototype.startsWith=()=>"changed";
      globalThis.result=original.call("abc",{toString(){calls++;for(let i=0;i<30;i++){}return "ab"}});`)).rejects.toMatchObject({budget:"steps"});
    snapshot=JSON.parse(await dump(realm,{onFailure:"checkpoint"}));
  }finally{await realm.close();}
  for(let cycle=0;cycle<2;cycle++){
    const restored=createRealm({snapshot});
    try{expect(await restored.evaluate(`return [calls,result,"abc".startsWith()];`)).toMatchObject({ok:true,returnValue:[1,true,"changed"]});}
    finally{await restored.close();}
  }
});
