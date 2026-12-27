import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "./index.js";

it.each([
  {name:"all then getter",source:"let n=0;Object.defineProperty(Array.prototype,'then',{configurable:true,get(){n++;mark();return undefined;}});const result=await Promise.all([1,2]);return [result[0],result[1],n];",expected:[1,2,1]},
  {name:"allSettled then getter",source:"let n=0;Object.defineProperty(Array.prototype,'then',{configurable:true,get(){n++;mark();return undefined;}});const result=await Promise.allSettled([1,Promise.reject(2)]);return [result[0].value,result[1].reason,n];",expected:[1,2,1]},
  {name:"custom all resolver",source:"const done=Promise.withResolvers();function C(exec){exec(v=>{mark();this.value=v;done.resolve(v);},done.reject);}C.resolve=Promise.resolve.bind(Promise);const p=Promise.all.call(C,[1,2]);const result=await done.promise;return [p.value===result,result[0],result[1]];",expected:[true,1,2]},
  {name:"custom any rejector",source:"const done=Promise.withResolvers();function C(exec){exec(done.resolve,e=>{const saved=e;mark();this.error=e;done.resolve(saved);});}C.resolve=Promise.resolve.bind(Promise);const p=Promise.any.call(C,[Promise.reject(1),Promise.reject(2)]);const result=await done.promise;return [p.error===result,result.name,result.errors[0],result.errors[1]];",expected:[true,"AggregateError",1,2]},
  {name:"bound custom all resolver",source:"const done=Promise.withResolvers();function C(exec){exec(function(v){mark();this.value=v;done.resolve(v);}.bind(this),done.reject);}C.resolve=Promise.resolve.bind(Promise);const p=Promise.all.call(C,[1]);const result=await done.promise;return [p.value===result,result[0]];",expected:[true,1]},
  {name:"Proxy custom all resolver",source:"const done=Promise.withResolvers();function C(exec){exec(new Proxy(v=>{this.value=v;done.resolve(v);},{apply(t,self,args){mark();return Reflect.apply(t,self,args);}}),done.reject);}C.resolve=Promise.resolve.bind(Promise);const p=Promise.all.call(C,[1]);const result=await done.promise;return [p.value===result,result[0]];",expected:[true,1]},
  {name:"throwing aggregate then getter",source:"const reason={};Object.defineProperty(Array.prototype,'then',{configurable:true,get(){mark();throw reason;}});return await Promise.all([1]).then(()=>false,e=>e===reason);",expected:true},
  {name:"any inherited then getter",source:"let n=0;Object.defineProperty(AggregateError.prototype,'then',{get(){n++;mark();return undefined;}});const done=Promise.withResolvers();function C(exec){exec(done.resolve,done.resolve);}C.resolve=Promise.resolve.bind(Promise);Promise.any.call(C,[Promise.reject(1)]);const result=await done.promise;return [result.name,result.errors[0],n];",expected:["AggregateError",1,1]},
  {name:"subclass aggregate result",source:"let n=0;Object.defineProperty(Array.prototype,'then',{configurable:true,get(){if(++n===1)mark();return undefined;}});class P extends Promise{};const p=P.all([1,2]);const result=await p;return [p instanceof P,result[0],result[1],n];",expected:[true,1,2,2]},
])("resumes aggregate settlement: $name",async ({source,expected})=>{
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,original.then(()=>{throw new Error("Missing aggregate checkpoint");})]);
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
  for(let cycle=0;cycle<2;cycle++)
    expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated aggregate work");}}}))
      .toMatchObject({ok:true,returnValue:expected});
});


it("resumes successive pauses within one aggregate resolver",async()=>{
  const source="const done=Promise.withResolvers();let count=0;function C(exec){exec(v=>{count++;mark(1);this.value=v;count++;mark(2);done.resolve(v);},done.reject);}C.resolve=Promise.resolve.bind(Promise);const p=Promise.all.call(C,[1,2]);const result=await done.promise;return [p.value===result,count,result[0],result[1]];";
  let snapshot;
  for(const point of [1,2]){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<point)throw new Error("Repeated aggregate work");
      if(n===point)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing aggregate checkpoint");})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:[true,2,1,2]});}
  }
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated aggregate work");}}}))
    .toMatchObject({ok:true,returnValue:[true,2,1,2]});
});

it.each(["missing value", "wrong value", "uncalled entry", "remaining entries", "wrong handler"])("rejects inconsistent aggregate continuation: %s",async change=>{
  const source="const done=Promise.withResolvers();function C(exec){exec(v=>{mark();done.resolve(v);},done.reject);}C.resolve=Promise.resolve.bind(Promise);return await Promise.all.call(C,[1]);";
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect((await execution).ok).toBe(true);}
  const [id,frame]=Object.entries(snapshot.heap).find(([,v]:[string,any])=>v.kind==="reflection-frame"&&v.operation==="Promise.aggregate")! as [string,any];
  const progress=snapshot.heap[frame.state.id].entries;
  const caller=Object.values(snapshot.heap).find((v:any)=>v.call?.frame?.id===Number(id)) as any;
  const entry=snapshot.heap[snapshot.heap[caller.call.callee.id].entry.id];
  if(change==="missing value")delete progress.value;
  else if(change==="wrong value")progress.value=frame.state;
  else if(change==="uncalled entry")entry.called=false;
  else if(change==="remaining entries")snapshot.heap[entry.aggregate.id].remaining=1;
  else caller.call.callee=snapshot.heap[entry.aggregate.id].capability.resolve;
  const {restore}=await import("./restore.js");
  expect(()=>restore(snapshot,{source})).toThrow();
});

it.each(["primitive error", "wrong resolver", "wrong argument", "wrong receiver"])("rejects inconsistent any settlement: %s",async change=>{
  const source="const done=Promise.withResolvers();function C(exec){exec(done.resolve,e=>{mark();done.resolve(e);});}C.resolve=Promise.resolve.bind(Promise);Promise.any.call(C,[Promise.reject(1)]);return (await done.promise).errors[0];";
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:1});}
  const frame=Object.values(snapshot.heap).find((v:any)=>v.kind==="reflection-frame"&&v.operation==="Promise.aggregate") as any;
  const progress=snapshot.heap[frame.state.id].entries;
  const aggregate=Object.values(snapshot.heap).find((v:any)=>v.kind==="promise-aggregate"&&v.method==="any") as any;
  if(change==="primitive error")progress.value=123;
  else if(change==="wrong resolver")frame.call.callee=aggregate.capability.resolve;
  else if(change==="wrong argument")snapshot.heap[frame.call.args.id].items[0]=999;
  else frame.call.thisValue=42;
  const {restore}=await import("./restore.js");
  expect(()=>restore(snapshot,{source})).toThrow();
});
