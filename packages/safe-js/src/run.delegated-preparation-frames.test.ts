import {expect,it} from "vitest";
import {declareHostOperation,dump,run} from "./index.js";

it.each([
  {name:"next then getter",next:"return {get then(){n++;mark();return r=>r({done:true,value:7});}};",close:"return {done:true,value:8};",operation:"next",expected:7},
  {name:"next constructor getter",next:"const p=Promise.resolve({done:true,value:7});Object.defineProperty(p,'constructor',{get(){n++;mark();return Promise;}});return p;",close:"return {done:true,value:8};",operation:"next",expected:7},
  {name:"return then getter",next:"return {done:false,value:7};",close:"return {get then(){n++;mark();return r=>r({done:true,value:8});}};",operation:"return",expected:8},
  {name:"return constructor getter",next:"return {done:false,value:7};",close:"const p=Promise.resolve({done:true,value:8});Object.defineProperty(p,'constructor',{get(){n++;mark();return Promise;}});return p;",operation:"return",expected:8}
])("retains delegated $name across checkpoints",async({next,close,operation,expected})=>{
  const source=`let n=0;const iterator={[Symbol.asyncIterator](){return this;},next(){${next}},return(){${close}}};async function* f(){return yield* iterator;}const g=f();${operation==="return"?"await g.next();":""}const result=await g.${operation}();return [result.value,result.done,n];`;
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing delegated checkpoint");})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:[expected,true,1]});}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated delegated preparation");}}}))
    .toMatchObject({ok:true,returnValue:[expected,true,1]});
});

it.each([
  {name:"throw method",source:"let n=0;const it={[Symbol.asyncIterator](){return this;},next(){return {done:false,value:1};},throw(e){return {get then(){n++;mark();return r=>r({done:true,value:e});}};}};async function* f(){return yield* it;}const g=f();await g.next();const result=await g.throw(7);return [result.value,result.done,n];",expected:[7,true,1]},
  {name:"missing throw closes",source:"let n=0;const it={[Symbol.asyncIterator](){return this;},next(){return {done:false,value:1};},return(){return {get then(){n++;mark();return r=>r({done:true});}};}};async function* f(){yield* it;}const g=f();await g.next();try{await g.throw(7);}catch(e){return [e instanceof TypeError,n];}",expected:[true,1]},
  {name:"next getter rejection",source:"const reason={};let n=0;const it={[Symbol.asyncIterator](){return this;},next(){return {get then(){n++;mark();throw reason;}};}};async function* f(){try{yield* it;}finally{n++;}}try{await f().next();}catch(e){return [e===reason,n];}",expected:[true,2]},
  {name:"return getter rejection",source:"const reason={};let n=0;const it={[Symbol.asyncIterator](){return this;},next(){return {done:false,value:1};},return(){return {get then(){n++;mark();throw reason;}};}};async function* f(){try{yield* it;}finally{n++;}}const g=f();await g.next();try{await g.return();}catch(e){return [e===reason,n];}",expected:[true,2]},
  {name:"self-deleting then getter",source:"let n=0;const result={done:true,value:7,get then(){n++;delete this.then;mark();return r=>r(this);}};const it={[Symbol.asyncIterator](){return this;},next(){return result;}};async function* f(){return yield* it;}return [(await f().next()).value,n];",expected:[7,1]},
  {name:"Proxy then lookup",source:"let n=0;const result=new Proxy({done:true,value:7},{get(t,k){if(k==='then'){n++;mark();return undefined;}return t[k];}});const it={[Symbol.asyncIterator](){return this;},next(){return result;}};async function* f(){return yield* it;}return [(await f().next()).value,n];",expected:[7,1]}
])("preserves delegated $name on restoration",async({source,expected})=>{
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing delegated checkpoint");})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated delegated preparation");}}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it("retains successive delegated next and return preparation checkpoints",async()=>{
  const source="let n=0;const it={[Symbol.asyncIterator](){return this;},next(){return {get then(){const value=++n;mark(value);return r=>r({done:false,value});}};},return(){return {get then(){n++;mark(n);return r=>r({done:true,value:3});}};}};async function* f(){return yield* it;}const g=f();return [(await g.next()).value,(await g.next()).value,(await g.return()).value,n];";
  let snapshot;
  for(const point of [1,2,3]){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((value:number)=>{
      if(value<point)throw new Error("Repeated delegated preparation");
      if(value===point)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing successive checkpoint");})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:[1,2,3,3]});}
  }
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated preparation");}}})).toMatchObject({ok:true,returnValue:[1,2,3,3]});
});

it.each(["missing operand","missing frame","wrong operation","sync delegation","yield phase"])("rejects inconsistent delegated preparation: %s",async change=>{
  const source="const it={[Symbol.asyncIterator](){return this;},next(){return {get then(){mark();return r=>r({done:true,value:7});}};}};async function* f(){return yield* it;}return (await f().next()).value;";
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:7});}
  const generator=Object.values(snapshot.heap).find((v:any)=>v.kind==="guest-generator"&&Object.values(v.expressionStates??{}).some((s:any)=>s.kind==="yield-delegate"&&s.frame!==undefined)) as any;
  const state=Object.values(generator.expressionStates).find((s:any)=>s.kind==="yield-delegate"&&s.frame!==undefined) as any;
  if(change==="missing operand")delete state.awaited;
  else if(change==="missing frame")delete state.frame;
  else if(change==="wrong operation")snapshot.heap[state.frame.id].operation="Reflect.get";
  else if(change==="sync delegation")state.async=false;
  else delete state.phase;
  const {restore}=await import("./restore.js");
  const {restoreDump}=await import("./snapshot/dump-format.js");
  expect(()=>restore(snapshot,{source})).toThrow();
  expect(()=>restoreDump(JSON.stringify(snapshot),{source})).toThrow();
});
