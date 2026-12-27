import {expect,it} from "vitest";
import {declareHostOperation,dump,run} from "./index.js";

it.each([
  {name:"then getter", setup:"const value={get then(){n++;mark();return resolve=>resolve(7);}};"},
  {name:"promise constructor getter", setup:"const value=Promise.resolve(7);Object.defineProperty(value,'constructor',{get(){n++;mark();return Promise;}});"}
].flatMap(test=>["for-await","yield-star"].map(consumer=>({...test,consumer}))))("retains async-from-sync $name in $consumer",async({setup,consumer})=>{
  const source=`let n=0;${setup}const iterable=[value];${consumer==="for-await"?"for await(const item of iterable)return [item,n];":"async function* f(){yield* iterable;}return [(await f().next()).value,n];"}`;
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing adapter checkpoint");})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:[7,1]});}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated adapter preparation");}}}))
    .toMatchObject({ok:true,returnValue:[7,1]});
});

it("rejects adapter preparation in delegated missing-throw cleanup",async()=>{
  const source="const value=Promise.resolve(7);Object.defineProperty(value,'constructor',{get(){mark();return Promise;}});async function* f(){yield* [value];}return (await f().next()).value;";
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:7});}
  const generator=Object.values(snapshot.heap).find((v:any)=>v.kind==="guest-generator"&&Object.values(v.expressionStates??{}).some((s:any)=>s.iterator?.prepare!==undefined)) as any;
  const state=Object.values(generator.expressionStates).find((s:any)=>s.iterator?.prepare!==undefined) as any;
  state.phase="close";state.completion.type="throw";state.awaitState.closeOnReject=false;
  const {restore}=await import("./restore.js");
  const {restoreDump}=await import("./snapshot/dump-format.js");
  expect(()=>restore(snapshot,{source})).toThrow();
  expect(()=>restoreDump(JSON.stringify(snapshot),{source})).toThrow();
});

it.each(["done mismatch","operand mismatch","missing frame","conflicting cleanup","missing operand"])("rejects inconsistent adapter preparation: %s",async change=>{
  const source="const value=Promise.resolve(7);Object.defineProperty(value,'constructor',{get(){mark();return Promise;}});for await(const x of [value])return x;";
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:7});}
  const generator=Object.values(snapshot.heap).find((v:any)=>v.kind==="guest-generator"&&Object.values(v.expressionStates??{}).some((s:any)=>s.iterator?.prepare!==undefined)) as any;
  const state=Object.values(generator.expressionStates).find((s:any)=>s.iterator?.prepare!==undefined) as any;
  if(change==="done mismatch")state.iterator.prepare.done=true;
  else if(change==="operand mismatch")state.iterator.prepare.value=8;
  else if(change==="missing frame")delete state.frame;
  else if(change==="conflicting cleanup")state.iterator.cleanup={reason:7};
  else delete state.iterator.prepare.value;
  const {restore}=await import("./restore.js");
  const {restoreDump}=await import("./snapshot/dump-format.js");
  expect(()=>restore(snapshot,{source})).toThrow();
  expect(()=>restoreDump(JSON.stringify(snapshot),{source})).toThrow();
});

it.each(["pending", "cleanup", "next value"])("continues adapter preparation into %s across successive checkpoints",async target=>{
  const source=target==="cleanup"
    ? "let n=0;const reason={};const value=Promise.resolve(7);Object.defineProperty(value,'constructor',{get(){n++;mark(1);throw reason;}});const it={[Symbol.iterator](){return this;},next(){return {done:false,value};},return(){mark(2);return {done:true};}};try{for await(const x of it){}}catch(e){return [e===reason,n];}"
    : target==="pending"
    ? "let n=0;const value={get then(){n++;mark(1);return r=>r(wait());}};for await(const x of [value])return [x,n];"
    : "let n=0;const values=[1,2].map(x=>({get then(){n++;mark(x);return r=>r(x);}}));const result=[];for await(const x of values)result.push(x);return [result,n];";
  const expected=target==="cleanup"?[true,1]:target==="pending"?[7,1]:[[1,2],2];
  let snapshot;
  for(const point of [1,2]){
    const entered=Promise.withResolvers<void>(),gate=Promise.withResolvers<number>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((x:number)=>{
      if(x<point)throw new Error("Repeated adapter effect");
      if(x===point)entered.resolve();
    },"re-issue"),wait:declareHostOperation(()=>{if(point===2){entered.resolve();return gate.promise;}return 7;},"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing successive checkpoint");})]);
    try{if(target!=="pending"||point===1)await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{gate.resolve(7);execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  }
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated adapter effect");},wait:declareHostOperation(()=>7,"re-issue")}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it.each([
  {name:"loop return value", body:"for await(const x of iterator)break;return [steps,n];",method:"next(){steps++;return {done:false,value:1};},return(){return {done:true,value};}",expected:[1,1]},
  {name:"delegated return value",body:"async function* f(){yield* iterator;}const g=f();await g.next();return [(await g.return(2)).value,steps,n];",method:"next(){steps++;return {done:false,value:1};},return(){return {done:true,value};}",expected:[7,1,1]},
  {name:"delegated throw value",body:"async function* f(){return yield* iterator;}const g=f();await g.next();return [(await g.throw(2)).value,steps,n];",method:"next(){steps++;return {done:false,value:1};},throw(){return {done:true,value};}",expected:[7,1,1]},
  {name:"completed loop step",body:"for await(const x of iterator)throw 'unexpected';return [steps,n];",method:"next(){steps++;return {done:true,value};}",expected:[1,1]},
  {name:"constructor rejection closes once",body:"try{for await(const x of iterator){}}catch(e){return [e===reason,steps,n,closed];}",method:"next(){steps++;return {done:false,value};},return(){closed++;return {done:true};}",reject:true,expected:[true,1,1,1]},
  {name:"completed rejection keeps iterator open",body:"try{for await(const x of iterator){}}catch(e){return [e===reason,steps,n,closed];}",method:"next(){steps++;return {done:true,value};},return(){closed++;return {done:true};}",reject:true,expected:[true,1,1,0]}
])("retains adapter preparation for $name",async({body,method,reject=false,expected})=>{
  const source=`let steps=0,n=0,closed=0;const reason={};const value=Promise.resolve(7);Object.defineProperty(value,'constructor',{get(){n++;mark();${reject?"throw reason":"return Promise"};}});const iterator={[Symbol.iterator](){return this;},${method}};${body}`;
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing adapter checkpoint");})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated adapter preparation");}}}))
    .toMatchObject({ok:true,returnValue:expected});
});
