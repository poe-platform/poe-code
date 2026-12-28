import {expect,it} from "vitest";
import {Budget,createRealm,declareHostOperation,dump,run} from "../../index.js";
import {isSandboxClosure,isSandboxPromise} from "../values.js";
import {getSandboxPrototype} from "../object-model.js";

it("releases the iterable input once its iterator owns iteration",async()=>{
  expect(await run(`return (await Array.fromAsync({
    payload:'x'.repeat(10000),
    [Symbol.iterator](){return [1][Symbol.iterator]();}
  },()=> 'y'.repeat(10000)))[0].length;`,{budget:new Budget({dataSize:22000})}))
    .toMatchObject({ok:true,returnValue:10000});
});

it.each([
  {input:'[1]',expected:['tick:1','map:1','tick:2','tick:3','tick:4','tick:5','done','tick:6']},
  {input:'{length:1,0:1}',expected:['map:1','tick:1','tick:2','done','tick:3','tick:4','tick:5','tick:6']},
  {input:'{[Symbol.asyncIterator](){let n=0;return {next(){return {done:n++>0,value:1}}}}}',expected:['map:1','tick:1','tick:2','tick:3','done','tick:4','tick:5','tick:6']}
])("preserves Array.fromAsync promise job order for $input",async({input,expected})=>{
  expect(await run(`const events=[];const p=Array.fromAsync(${input},x=>{events.push('map:'+x);return x});p.then(()=>events.push('done'));
    let ticks=Promise.resolve();for(let i=1;i<=6;i++)ticks=ticks.then(()=>events.push('tick:'+i));await p;await ticks;return events;`))
    .toMatchObject({ok:true,returnValue:expected});
});

it("uses captured intrinsics after global methods are replaced",async()=>{
  expect(await run(`const from=Array.fromAsync;const original=Array.prototype;const input={length:1,0:7};
    function bad(){throw 'replaced'}Reflect.apply=bad;Object.defineProperty=bad;
    globalThis.Object=bad;globalThis.Array=bad;globalThis.Promise=bad;globalThis.TypeError=bad;
    const result=await from(input,x=>x);return [result[0],result.length,result.__proto__===original];`))
    .toMatchObject({ok:true,returnValue:[7,1,true]});
});

it("runs built-in frames with guest string compilation disabled",async()=>{
  const realm=createRealm({stringCompilation:"deny"});
  try{expect(await realm.evaluate("return await Array.fromAsync([1],x=>x+6)")).toMatchObject({ok:true,returnValue:[7]});}
  finally{await realm.close();}
});

it("keeps the intrinsic realm on direct SDK invocation",async()=>{
  const original=await run("return [Array.fromAsync,Array.prototype,Promise.prototype]");
  const values=original.returnValue;
  if(!Array.isArray(values)||!isSandboxClosure(values[0]))throw new Error("Missing intrinsic export");
  const pending=await values[0].call([[7]],{stack:[],thisValue:undefined});
  if(!isSandboxPromise(pending))throw new Error("Missing async result");
  expect(getSandboxPrototype(pending)).toBe(values[2]);
  const result=await pending.promise;
  expect(result).toEqual([7]);
  expect(getSandboxPrototype(result)).toBe(values[1]);
});

it("preserves Array static property order",async()=>{
  expect(await run("return Object.getOwnPropertyNames(Array).filter(x=>['from','fromAsync','of'].includes(x));"))
    .toMatchObject({ok:true,returnValue:["from","fromAsync","of"]});
});

it("uses the built-in's realm when another realm calls it",async()=>{
  const first=(await run("return [Array.fromAsync,Array.prototype]")).returnValue;
  const caller=(await run("return async function(from){return await from([7]);}")).returnValue;
  if(!Array.isArray(first)||!isSandboxClosure(caller))throw new Error("Missing realm exports");
  const pending=await caller.call([first[0]],{stack:[],thisValue:undefined});
  if(!isSandboxPromise(pending))throw new Error("Missing borrowed result");
  const result=await pending.promise;
  expect(result).toEqual([7]);
  expect(getSandboxPrototype(result)).toBe(first[1]);
});

it("restores built-in frames without compiling engine code against guest string limits",async()=>{
  const source="return await Array.fromAsync([1],async x=>await wait(x));";
  let snapshot;
  for(let cycle=0;cycle<2;cycle++){
    const pending=Promise.withResolvers<number>();
    const execution=run(source,{snapshot,budget:new Budget({stringLength:1000}),bindings:{wait:declareHostOperation(()=>pending.promise,"re-issue")}});
    try{snapshot=JSON.parse(await dump(execution));}
    finally{pending.resolve(7);expect(await execution).toMatchObject({ok:true,returnValue:[7]});}
  }
  expect(await run(source,{snapshot,budget:new Budget({stringLength:1000}),bindings:{wait:declareHostOperation(()=>7,"re-issue")}}))
    .toMatchObject({ok:true,returnValue:[7]});
});

it.each(["revision","extra field"])("rejects an incompatible built-in source %s",async kind=>{
  const source="return await Array.fromAsync([1],async x=>await wait(x));";
  const pending=Promise.withResolvers<number>();
  const execution=run(source,{bindings:{wait:declareHostOperation(()=>pending.promise,"re-issue")}});
  let snapshot;
  try{snapshot=JSON.parse(await dump(execution));}
  finally{pending.resolve(7);expect(await execution).toMatchObject({ok:true,returnValue:[7]});}
  const builtin=Object.values(snapshot.heap).find((node:any)=>node.kind==="builtin-source") as Record<string,unknown>;
  expect(builtin).toBeDefined();
  if(kind==="revision")builtin.name="Array.fromAsync/unknown";
  else builtin.body="return 1;";
  await expect(run(source,{snapshot,bindings:{wait:()=>7}})).rejects.toMatchObject({name:"SnapshotValidationError",code:"invalidValue"});
});
