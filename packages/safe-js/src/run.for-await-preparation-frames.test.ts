import {expect,it} from "vitest";
import {declareHostOperation,dump,run} from "./index.js";

it.each([
  {name:"next then getter",next:"return {get then(){n++;mark();return r=>r({done:false,value:7});}};",close:"return {done:true};"},
  {name:"next constructor getter",next:"const p=Promise.resolve({done:false,value:7});Object.defineProperty(p,'constructor',{get(){n++;mark();return Promise;}});return p;",close:"return {done:true};"},
  {name:"return then getter",next:"return {done:false,value:7};",close:"return {get then(){n++;mark();return r=>r({done:true});}};"},
  {name:"return constructor getter",next:"return {done:false,value:7};",close:"const p=Promise.resolve({done:true});Object.defineProperty(p,'constructor',{get(){n++;mark();return Promise;}});return p;"}
])("retains for-await $name across checkpoints",async({next,close})=>{
  const source=`let n=0;let value;const iterator={[Symbol.asyncIterator](){return this;},next(){${next}},return(){${close}}};for await(const x of iterator){value=x;break;}return [value,n];`;
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing for-await preparation checkpoint");})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:[7,1]});}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated for-await preparation");}}}))
    .toMatchObject({ok:true,returnValue:[7,1]});
});

it.each([
  {name:"next then getter rejection",source:"const reason={};const it={[Symbol.asyncIterator](){return this;},next(){return {get then(){mark();throw reason;}};}};try{for await(const x of it){}}catch(e){return e===reason;}",expected:true},
  {name:"close then getter rejection",source:"const reason={};const it={[Symbol.asyncIterator](){return this;},next(){return {value:7,done:false};},return(){return {get then(){mark();throw reason;}};}};try{for await(const x of it){break;}}catch(e){return e===reason;}",expected:true},
  {name:"close preserves body throw",source:"const reason={};const it={[Symbol.asyncIterator](){return this;},next(){return {value:7,done:false};},return(){return {get then(){mark();throw 9;}};}};try{for await(const x of it){throw reason;}}catch(e){return e===reason;}",expected:true},
  {name:"self deleting getter",source:"let n=0;const result={done:false,value:7,get then(){n++;delete this.then;mark();return r=>r(this);}};const it={[Symbol.asyncIterator](){return this;},next(){return result;}};for await(const x of it){return [x,n];}",expected:[7,1]},
  {name:"Proxy getter",source:"let n=0;const it={[Symbol.asyncIterator](){return this;},next(){return new Proxy({done:false,value:7},{get(t,k){if(k==='then'){n++;mark();return undefined;}return t[k];}});}};for await(const x of it){return [x,n];}",expected:[7,1]},
  {name:"async generator loop",source:"let n=0;async function* f(){const it={[Symbol.asyncIterator](){return this;},next(){return {get then(){n++;mark();return r=>r({done:false,value:7});}};}};for await(const x of it){yield x;break;}}const g=f();return [(await g.next()).value,(await g.next()).done,n];",expected:[7,true,1]},
  {name:"constructor getter throws",source:"const reason={};const it={[Symbol.asyncIterator](){return this;},next(){const p=Promise.resolve({done:false,value:7});Object.defineProperty(p,'constructor',{get(){mark();throw reason;}});return p;}};try{for await(const x of it){}}catch(e){return e===reason;}",expected:true}
])("preserves $name through restoration",async({source,expected})=>{
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing preparation checkpoint");})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated preparation");}}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it("retains successive next and close preparation checkpoints",async()=>{
  const source="let n=0;const seen=[];const it={[Symbol.asyncIterator](){return this;},next(){return {get then(){const value=++n;mark(value);return r=>r({done:false,value});}};},return(){return {get then(){n++;mark(n);return r=>r({done:true});}};}};for await(const x of it){seen.push(x);if(x===2)break;}return [seen,n];";
  let snapshot;
  for(const point of [1,2,3]){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((value:number)=>{
      if(value<point)throw new Error("Repeated iterator preparation");
      if(value===point)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing successive checkpoint");})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:[[1,2],3]});}
  }
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated preparation");}}})).toMatchObject({ok:true,returnValue:[[1,2],3]});
});

it.each(["missing operand","missing frame","wrong operation","sync loop","body phase"])("rejects inconsistent iterator preparation: %s",async change=>{
  const source="const it={[Symbol.asyncIterator](){return this;},next(){return {get then(){mark();return r=>r({done:true});}};}};for await(const x of it){}return 7;";
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:7});}
  const generator=Object.values(snapshot.heap).find((v:any)=>v.kind==="guest-generator"&&Object.values(v.expressionStates??{}).some((s:any)=>s.kind==="for-of-iterator"&&s.frame!==undefined)) as any;
  const state=Object.values(generator.expressionStates).find((s:any)=>s.kind==="for-of-iterator"&&s.frame!==undefined) as any;
  if(change==="missing operand")delete state.awaited;
  else if(change==="missing frame")delete state.frame;
  else if(change==="wrong operation")snapshot.heap[state.frame.id].operation="Reflect.get";
  else if(change==="sync loop")state.async=false;
  else state.phase="body";
  const {restore}=await import("./restore.js");
  const {restoreDump}=await import("./snapshot/dump-format.js");
  expect(()=>restore(snapshot,{source})).toThrow();
  expect(()=>restoreDump(JSON.stringify(snapshot),{source})).toThrow();
});
