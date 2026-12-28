import {expect, it} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name:"inherited promise species",source:"const p=Promise.resolve(42);Object.defineProperty(p,'constructor',{value:Object.create(Object.create(Object.create({[Symbol.species]:Promise})))});return await p.then(v=>v);",expected:42,steps:1},
  {name:"one-step finally lookup",source:"return await Promise.resolve(42).finally(()=>{});",expected:42,steps:1},
  {name:"finally accessors and guest then",source:"let constructors=0,species=0,gets=0,calls=0,cleanup=0;const p={get constructor(){constructors++;return {get [Symbol.species](){species++;return Promise;}};},get then(){gets++;return (a,b)=>{calls++;return a(42);};}};const value=await Promise.prototype.finally.call(p,()=>{cleanup++;});return [value,constructors,species,gets,calls,cleanup];",expected:[42,1,1,1,1,1],steps:1},
  {name:"proxy promise species",source:"let gets=0;const ctor=new Proxy(Promise,{get(t,k,r){gets++;return Reflect.get(t,k,r);}});const p=Promise.resolve(55);Object.defineProperty(p,'constructor',{value:ctor});const v=await p.finally(()=>{});return [v,gets];",expected:[55,4],steps:1},
  {name:"subclass promise species",source:"let constructed=0;class Sub extends Promise{constructor(exec){constructed++;super(exec);}}const p=Promise.resolve(55);Object.defineProperty(p,'constructor',{value:Sub});const v=await p.finally(()=>{});return [v,constructed];",expected:[55,5],steps:1},
  {name:"subclass cleanup resolution",source:"class Sub extends Promise{}const recv={constructor:Sub,then(a,b){return a(55);}};return await Promise.prototype.finally.call(recv,()=>{});",expected:55,steps:1},
  {name:"proxy cleanup resolution",source:"const ctor=new Proxy(Promise,{get(t,k,r){return Reflect.get(t,k,r);}});const recv={constructor:ctor,then(a,b){return a(55);}};return await Promise.prototype.finally.call(recv,()=>{});",expected:55,steps:1},
  {name:"finally preserves rejection",source:"let calls=0;try{await Promise.reject('bad').finally(()=>{calls++;});}catch(e){return [e,calls];}",expected:["bad",1],steps:1}
])("retains $name across $steps-step slices",async({source,expected,steps})=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue:expected});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<140;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:steps})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});

it.each(["missing child", "getter child", "changed arguments"])("rejects inconsistent finally invocation: %s", async change => {
  const {declareHostOperation} = await import("./index.js");
  const {restore} = await import("./restore.js");
  const source = "const p={then(a){mark();return a(7);}};return await Promise.prototype.finally.call(p,()=>{});";
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {bindings:{mark:declareHostOperation(()=>entered.resolve(), "re-issue")}});
  await entered.promise;
  let snapshot;
  try {await execution.pause(); snapshot=JSON.parse(await dump(execution));}
  finally {execution.resume(); expect(await execution).toMatchObject({ok:true,returnValue:7});}
  expect(()=>restore(snapshot,{source})).not.toThrow();
  const frame = Object.values(snapshot.heap).find((entry:any)=>entry.kind==="reflection-frame" && entry.operation==="Promise.prototype.finally") as any;
  expect(snapshot.heap[frame.state.id].entries.phase).toBe("invoke");
  if(change==="missing child") delete frame.call;
  else if(change==="getter child") frame.call.getter=true;
  else snapshot.heap[frame.call.args.id].items=[1,1];
  expect(()=>restore(snapshot,{source})).toThrow();
});
