import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "./index.js";

it.each([
  {name:"then callback result", source:"let calls=0,n=0;const value={get then(){n++;mark();return undefined;}};const result=await Promise.resolve(1).then(()=>{calls++;return value;});return [result===value,calls,n];", expected:[true,1,1]},
  {name:"catch callback result", source:"let calls=0,n=0;const value={get then(){n++;mark();return undefined;}};const result=await Promise.reject(1).catch(()=>{calls++;return value;});return [result===value,calls,n];", expected:[true,1,1]},
  {name:"throwing result getter",source:"const reason={};const value={get then(){mark();throw reason;}};return await Promise.resolve().then(()=>value).catch(e=>e===reason);",expected:true},
  {name:"Proxy result getter",source:"let n=0;const value=new Proxy({},{get(t,k){if(k==='then'){n++;mark();}return undefined;}});return [await Promise.resolve().then(()=>value)===value,n];",expected:[true,1]},
  {name:"self deleting result getter",source:"let n=0;const value={get then(){delete this.then;n++;mark();return undefined;}};return [await Promise.resolve().then(()=>value)===value,n];",expected:[true,1]},
  {name:"returned then method",source:"let n=0;const value={get then(){n++;mark();return resolve=>resolve(7);}};return [await Promise.resolve().then(()=>value),n];",expected:[7,1]},
  {name:"subclass callback result",source:"let n=0;class P extends Promise{};const value={get then(){if(++n===1)mark();return undefined;}};const p=P.resolve().then(()=>value);return [p instanceof P,await p===value,n];",expected:[true,true,2]},
  {name:"custom species resolver",source:"let calls=0;function C(exec){return new Promise((resolve,reject)=>exec(v=>{mark();resolve(v);},reject));}const p=Promise.resolve(3);p.constructor={[Symbol.species]:C};return await p.then(x=>{calls++;return x+calls;});",expected:4},
  {name:"custom species rejector",source:"const reason={};function C(exec){return new Promise((resolve,reject)=>exec(resolve,e=>{mark();reject(e);}));}const p=Promise.resolve();p.constructor={[Symbol.species]:C};return await p.then(()=>{throw reason;}).catch(e=>e===reason);",expected:true},
  {name:"tail-called species resolver",source:"function C(exec){return new Promise((resolve,reject)=>{function finish(v,x){mark();resolve(v+x+this.n);}exec(function(v){return finish.call({n:1},v,2);},reject);});}const p=Promise.resolve(3);p.constructor={[Symbol.species]:C};return await p.then(x=>x);",expected:6},
])("retains $name while resolving its then property", async ({source,expected}) => {
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,original.then(()=>{throw new Error("Missing resolution checkpoint");})]);
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
  for(let cycle=0;cycle<2;cycle++)
    expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated resolution work");}}}))
      .toMatchObject({ok:true,returnValue:expected});
});

it("resumes successive checkpoints after a callback has returned",async()=>{
  const source="let calls=0,n=0;const value={get then(){n++;mark(1);n++;mark(2);return undefined;}};const result=await Promise.resolve().then(()=>{calls++;return value;});return [result===value,calls,n];";
  let snapshot;
  for(const point of [1,2]){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<point)throw new Error("Repeated callback resolution");
      if(n===point)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing resolution checkpoint");})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:[true,1,2]});}
  }
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated callback resolution");}}}))
    .toMatchObject({ok:true,returnValue:[true,1,2]});
});

it.each(["missing settlement", "wrong status", "wrong value", "wrong receiver"])("rejects inconsistent reaction settlement: %s",async change=>{
  const source="const value={get then(){mark();return undefined;}};return await Promise.resolve().then(()=>value)===value;";
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:true});}
  const reaction=Object.values(snapshot.heap).find((v:any)=>v.kind==="promise-reaction"&&v.settlement!==undefined) as any;
  if(change==="missing settlement")delete reaction.settlement;
  else if(change==="wrong status")reaction.settlement.status="rejected";
  else if(change==="wrong value")reaction.settlement.value=999;
  else reaction.call.thisValue=42;
  const {restore}=await import("./restore.js");
  expect(()=>restore(snapshot,{source})).toThrow();
});

