import {expect,it} from "vitest";
import {Budget,createRealm,dump,run} from "./index.js";
import {invokeBuiltinClosure} from "./interp/builtin-call.js";
import {createSandboxClosure,isSandboxClosure,isSandboxPromise} from "./interp/values.js";

it.each([
  {name:"eval",target:"eval"},
  {name:"guest function",target:"function(){return Array(4)}"},
  {name:"bound eval",target:"eval.bind(null)"},
  {name:"proxy function",target:"new Proxy(function(){return Array(4)},{})"}
].flatMap(test=>["call","construct","builtin"].map(entry=>({...test,entry}))))("charges external $entry tail calls to $name to their caller",async({target,entry})=>{
  const foreign=(await run(`return ${target}`)).returnValue;
    const callerBudget=new Budget({arrayLength:entry==="builtin"?10:3});
    const caller=(await run('return function(target){return target("Array(4)")}',{budget:callerBudget})).returnValue;
    if(!isSandboxClosure(caller))throw new Error("Expected function");
    const result=entry==="builtin"?invokeBuiltinClosure(caller,[foreign],new Budget({arrayLength:3}),undefined,undefined)
      :entry==="construct"?caller.construct!([foreign]):caller.call([foreign]);
    await expect(result).rejects.toMatchObject({code:"budgetExceeded",budget:"arrayLength",limit:3});
});

it("keeps restored exported tail calls on the restored execution budget",async()=>{
  const source='return function(target){return target("Array(4)")}';
  const original=await run(source,{budget:new Budget({arrayLength:3})});
  const snapshot=JSON.parse(await dump(original));
  const foreign=(await run('return eval')).returnValue;
  for(let cycle=0;cycle<2;cycle++){
    const result=await run(source,{snapshot,budget:new Budget({arrayLength:3})});
    const caller=result.returnValue;
    if(!isSandboxClosure(caller))throw new Error("Expected restored function");
    await expect(caller.call([foreign])).rejects.toMatchObject({code:"budgetExceeded",budget:"arrayLength",limit:3});
  }
});

it("keeps concurrent async tail targets on independent caller budgets",async()=>{
  const foreign=(await run('return async function(){await Promise.resolve();return Array(4)}')).returnValue;
  const callers=await Promise.all([3,10].map(arrayLength=>run('return function(target){return target()}',{budget:new Budget({arrayLength})})));
  const results=await Promise.allSettled(callers.map(async result=>{
    if(!isSandboxClosure(result.returnValue))throw new Error("Expected function");
    const value=await result.returnValue.call([foreign]);
    return isSandboxPromise(value)?await value.promise:value;
  }));
  expect(results[0]).toMatchObject({status:"rejected",reason:{code:"budgetExceeded",budget:"arrayLength",limit:3}});
  expect(results[1]).toMatchObject({status:"fulfilled",value:[undefined,undefined,undefined,undefined]});
});

it.each(["bound","proxy"])("keeps the initial %s function's budget across tail handoffs",async(kind)=>{
  const foreign=(await run('return function(){return Array(4)}')).returnValue;
  const caller=(await run(`const f=function(target){return target()};return ${kind==="bound"?"f.bind(null)":"new Proxy(f,{})"}`,
    {budget:new Budget({arrayLength:3})})).returnValue;
  if(!isSandboxClosure(caller))throw new Error("Expected function");
  await expect(caller.call([foreign])).rejects.toMatchObject({code:"budgetExceeded",budget:"arrayLength",limit:3});
});

it.each(["run","realm"])("charges a foreign callback to the %s host bridge budget",async(api)=>{
  const foreign=(await run('globalThis.allocate=()=>Array(4);return function(){return allocate()}')).returnValue;
  const options={budget:new Budget({arrayLength:3}),bindings:{foreign,host:async(callback:()=>Promise<unknown>)=>callback()}};
  if(api==="run")await expect(run('return await host(foreign)',options))
    .rejects.toMatchObject({code:"budgetExceeded",budget:"arrayLength",limit:3});
  else{
    const realm=createRealm(options);
    try{await expect(realm.evaluate('return await host(foreign)'))
      .rejects.toMatchObject({code:"budgetExceeded",budget:"arrayLength",limit:3});}
    finally{await realm.close();}
  }
});

it.each([2,4])("keeps an active legacy callback's compilation owner for a foreign tail target allocating %s entries",async(length)=>{
  const foreign=(await run(`return function(){return Array(${length}).length}`)).returnValue;
  const invoke=createSandboxClosure({call:async([callback])=>{
    if(!isSandboxClosure(callback))throw new Error("Expected callback");
    return await callback.call([]);
  }});
  const result=run('return await invoke(()=>foreign())',{budget:new Budget({arrayLength:3}),bindings:{foreign,invoke}});
  if(length===2)expect(await result).toMatchObject({ok:true,returnValue:2});
  else await expect(result).rejects.toMatchObject({code:"budgetExceeded",budget:"arrayLength",limit:3});
});
