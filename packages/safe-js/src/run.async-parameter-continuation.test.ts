import {expect,it} from "vitest";
import {declareHostOperation,dump,run} from "./index.js";

it.each([false,true])("keeps the async call site on parameter rejection (checkpoint=%s)",async checkpoint=>{
  const source="function child(){mark();return 7}async function work(a=child(),{x}=null){}try{await work()}catch(e){return e.stack}";
  let reached!:()=>void;
  const ready=new Promise<void>(resolve=>{reached=resolve;});
  const original=run(source,{bindings:{mark:declareHostOperation(()=>reached(),"re-issue")}});
  let snapshot;
  await ready;
  try{if(checkpoint){await original.pause();snapshot=JSON.parse(await dump(original));}}
  finally{original.resume();}
  const result=await original;
  expect(result.ok).toBe(true);
  expect(result.returnValue).toContain("    at work (line 1, column ");
  if(checkpoint){
    const restored=await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Initializer repeated");},"re-issue")}});
    expect(restored.ok).toBe(true);
    expect(restored.returnValue).toBe(result.returnValue);
  }
});

it.each([
  {name:"function parameters",body:"async function work(a=(events.push('a'),3),b=child()){return [a,b,events]}return await work()",expected:[3,7,["a","child"]]},
  {name:"arrow parameters",body:"const work=async(a=(events.push('a'),3),b=child())=>[a,b,events];return await work()",expected:[3,7,["a","child"]]},
  {name:"concise body entry",body:"const work=async(x=(mark(),7))=>x;return await work()",expected:7},
  {name:"eager body before first await",body:"async function work(){const n=child();events.push('body');await Promise.resolve();events.push('resumed');return n}const p=work();events.push('caller');return [await p,events]",expected:[7,["child","body","caller","resumed"]]},
  {name:"parameter rejection",body:"async function work(a=child(),b=(()=>{throw new TypeError('parameter')})()){events.push('body')}const p=work();events.push('caller');try{await p}catch(e){return [e.name,e.message,events]}",expected:["TypeError","parameter",["child","caller"]]},
  {name:"body rejection",body:"async function work(a=child()){throw new TypeError('body')}const p=work();events.push('caller');try{await p}catch(e){return [e.name,e.message,events]}",expected:["TypeError","body",["child","caller"]]},
  {name:"nested async defaults",body:"async function inner(n=child()){return n}async function outer(p=inner()){return [await p,events]}return await outer()",expected:[7,["child"]]},
  {name:"returned thenable",body:"async function work(n=child()){return {then(resolve){events.push('then');resolve(n)}}}const p=work();events.push('caller');return [await p,events]",expected:[7,["child","caller","then"]]},
  {name:"tagged rest parameter",body:"async function work(strings,...{0:n=child()}){return [strings.raw[0],n]}return await work`tag${undefined}`",expected:["tag",7]},
  {name:"method environment",body:"class Base{read(){return this.n}}class Work extends Base{async read(n=child()){return [super.read(),n,arguments.length]}}const value=new Work();value.n=9;return await value.read()",expected:[9,7,0]},
])("resumes an async prefix: $name",async({body,expected})=>{
  const source=`const events=[];function child(){mark();events.push('child');return 7}${body}`;
  let reached!:()=>void;
  const ready=new Promise<void>(resolve=>{reached=resolve;});
  const original=run(source,{bindings:{mark:declareHostOperation(()=>reached(),"re-issue")}});
  await Promise.race([ready,original.then(()=>{throw new Error("Completed before parameter checkpoint");})]);
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
  for(let cycle=0;cycle<2;cycle++)
    expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{
      throw new Error("Completed initializer repeated");
    },"re-issue")}})).toMatchObject({ok:true,returnValue:expected});
});

it.each([false,true])("retains the async function's Promise and Error realm (throws=%s)",async throws=>{
  const owner=await run(`const work=async function(mark,n=(function(){mark();return 7})()){
    ${throws?"throw new TypeError('foreign')":"return n"}};
    work.promisePrototype=Promise.prototype;work.errorPrototype=TypeError.prototype;return work`);
  expect(owner.ok).toBe(true);
  const source=`const p=foreign(mark);try{return [await p,Object.getPrototypeOf(p)===foreign.promisePrototype]}
    catch(e){return [e.message,Object.getPrototypeOf(p)===foreign.promisePrototype,Object.getPrototypeOf(e)===foreign.errorPrototype]}`;
  const expected=throws?["foreign",true,true]:[7,true];
  let reached!:()=>void;
  const ready=new Promise<void>(resolve=>{reached=resolve;});
  const original=run(source,{bindings:{foreign:owner.returnValue,mark:declareHostOperation(()=>reached(),"re-issue")}});
  await ready;
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Initializer repeated");},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it("recaptures parameters, body prefix and the subsequent await on the same async frame",async()=>{
  const source="const events=[];function step(n){mark(n);events.push(n);return n}async function work(a=step(1)){const b=step(2);await wait();return[a,b,events]}return await work()";
  let snapshot;
  for(let stage=1;stage<=3;stage++){
    let reached!:()=>void,finish!:()=>void;
    const ready=new Promise<void>(resolve=>{reached=resolve;});
    const pending=new Promise<void>(resolve=>{finish=resolve;});
    const original=run(source,{snapshot,bindings:{
      mark:declareHostOperation((n:number)=>{expect(n).toBeGreaterThanOrEqual(stage);if(n===stage)reached();},"re-issue"),
      wait:declareHostOperation(()=>{if(stage===3){reached();return pending;}return Promise.resolve();},"re-issue")
    }});
    await Promise.race([ready,original.then(()=>{throw new Error("Completed before checkpoint");})]);
    try{if(stage<3)await original.pause();snapshot=JSON.parse(await dump(original));}
    finally{finish();original.resume();expect(await original).toMatchObject({ok:true,returnValue:[1,2,[1,2]]});}
  }
  expect(await run(source,{snapshot,bindings:{
    mark:declareHostOperation(()=>{throw new Error("Completed prefix repeated");},"re-issue"),
    wait:declareHostOperation(()=>Promise.resolve(),"re-issue")
  }})).toMatchObject({ok:true,returnValue:[1,2,[1,2]]});
});


it("preserves legacy promise allocation and settlement order through an async prefix",async()=>{
  const {interpret}=await import("./interp/interpreter.js");
  const {parseModule}=await import("./parse/parser.js");
  const {createExecutionRoot}=await import("./parse/execution-root.js");
  const {PromiseReplay,promiseReplayContext}=await import("./interp/promise-replay.js");
  const {Budget}=await import("./interp/budget.js");
  const {createPromiseGlobals}=await import("./interp/promise.js");
  const source="async function work(){return await Promise.resolve(7)}return await work()";
  // Recorded with the runtime before caller-owned async prefix frames.
  const previous={version:1 as const,steps:12,promises:2,settlements:[{id:2,step:12},{id:1,step:12}]};
  for(const snapshot of [undefined,previous]){
    const history=new PromiseReplay(snapshot),budget=new Budget();
    const execution=promiseReplayContext.run(history,()=>interpret(createExecutionRoot(parseModule(source)),{
      budget,bindings:createPromiseGlobals({budget})
    }));
    try{
      expect(await Promise.race([execution,new Promise(resolve=>setImmediate(()=>resolve("stalled")))]))
        .toMatchObject({ok:true,returnValue:7});
      expect(history.snapshot()).toEqual(previous);
    }finally{history.fail(new Error("Replay test complete"));await execution.catch(()=>undefined);}
  }
});

it.each(["parameter","body"])("reports a detached %s rejection after restoring its unreturned async prefix",async phase=>{
  const source=`function child(){mark();return 7}async function work(n=child(),bad=${phase==="parameter"?"(()=>{throw 'boom'})()":"0"}){throw 'boom'}work();return 'ok'`;
  let reached!:()=>void;
  const ready=new Promise<void>(resolve=>{reached=resolve;});
  const original=run(source,{bindings:{mark:declareHostOperation(()=>reached(),"re-issue")}});
  const outcome=original.then(value=>value,error=>error);
  await ready;
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await outcome).toMatchObject({name:"UnhandledRejectionError",reason:"boom"});}
  await expect(run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Initializer repeated");},"re-issue")}}))
    .rejects.toMatchObject({name:"UnhandledRejectionError",reason:"boom"});
});
