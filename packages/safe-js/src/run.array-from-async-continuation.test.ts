import {expect,it} from "vitest";
import {declareHostOperation,dump,run} from "./index.js";

it.each([
  {name:"iterator method getter",source:"const input={get [Symbol.iterator](){n++;mark();return function(){return [7][Symbol.iterator]();};}};return [await Array.fromAsync(input),n];"},
  {name:"iterator factory",source:"const input={[Symbol.iterator](){n++;mark();return [7][Symbol.iterator]();}};return [await Array.fromAsync(input),n];"},
  {name:"iterator next getter",source:"const input={[Symbol.asyncIterator](){let i=0;return {get next(){n++;mark();return ()=>({done:i++>0,value:7});}};}};return [await Array.fromAsync(input),n];"},
  {name:"constructor",source:"function C(){n++;mark();return [];}return [await Array.fromAsync.call(C,[7]),n];"},
  {name:"array-like length getter",source:"const input={get length(){n++;mark();return 1;},0:7};return [await Array.fromAsync(input),n];"},
  {name:"array-like length coercion",source:"const input={length:{valueOf(){n++;mark();return 1;}},0:7};return [await Array.fromAsync(input),n];"},
  {name:"array-like element getter",source:"const input={length:1,get 0(){n++;mark();return 7;}};return [await Array.fromAsync(input),n];"},
  {name:"result done getter",source:"const input={[Symbol.asyncIterator](){let i=0;return {next(){return i++?{done:true}:{get done(){n++;mark();return false;},value:7};}};}};return [await Array.fromAsync(input),n];"},
  {name:"result value getter",source:"const input={[Symbol.asyncIterator](){let i=0;return {next(){return i++?{done:true}:{done:false,get value(){n++;mark();return 7;}};}};}};return [await Array.fromAsync(input),n];"},
  {name:"yielded then getter",source:"const input=[{get then(){n++;mark();return r=>r(7);}}];return [await Array.fromAsync(input),n];"},
  {name:"yielded promise constructor",source:"const value=Promise.resolve(7);Object.defineProperty(value,'constructor',{get(){n++;mark();return Promise;}});return [await Array.fromAsync([value]),n];"},
  {name:"mapping callback",source:"return [await Array.fromAsync([3],x=>{n++;mark();return x+4;}),n];"},
  {name:"iterator next",source:"const input={[Symbol.asyncIterator](){return this;},next(){if(n)return {done:true};n++;mark();return {done:false,value:7};}};return [await Array.fromAsync(input),n];"},
  {name:"array-like value preparation",source:"const input={length:1,0:{get then(){n++;mark();return r=>r(7);}}};return [await Array.fromAsync(input),n];"},
  {name:"output definition",source:"function C(){return new Proxy([],{defineProperty(t,k,d){if(k==='0'){n++;mark();}return Reflect.defineProperty(t,k,d);}});}const a=await Array.fromAsync.call(C,[7]);return [[a[0]],n];"},
  {name:"output length write",source:"function C(){return new Proxy([],{set(t,k,v,r){if(k==='length'){n++;mark();}return Reflect.set(t,k,v,r);}});}const a=await Array.fromAsync.call(C,[7]);return [[a[0]],n];"}
])("retains Array.fromAsync $name across checkpoints",async({source})=>{
  source="let n=0;"+source;
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing Array.fromAsync checkpoint");})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:[[7],1]});}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated Array.fromAsync work");}}}))
    .toMatchObject({ok:true,returnValue:[[7],1]});
});

it.each([false,true].flatMap(async=>["getter","call","result then"].map(phase=>({async,phase}))))(
  "retains $phase cleanup after a mapper throw (async=$async)",async({async,phase})=>{
    const source=`let n=0,closed=0;const reason={};const input={[Symbol.${async?"asyncIterator":"iterator"}](){return this;},
      next(){return {done:false,value:7};},get return(){${phase==="getter"?"n++;mark();":""}return function(){closed++;
        ${phase==="call"?"n++;mark();":""}return ${phase==="result then"?'{get then(){n++;mark();return r=>r({done:true});},done:true,value:{get then(){n++;mark();return r=>r(0);}}}':'{done:true}'};};}};
      try{await Array.fromAsync(input,()=>{throw reason;});}catch(e){return [e===reason,n,closed];}`;
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing cleanup checkpoint");})]);
    let snapshot;
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:[true,1,1]});}
    expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated cleanup work");}}}))
      .toMatchObject({ok:true,returnValue:[true,1,1]});
  }
);

it("retains successive pending mapper calls and completed output",async()=>{
  const source=`let calls=0;return [await Array.fromAsync([3,4],async value=>{calls++;return await wait(value);}),calls];`;
  let snapshot;
  for(const value of [3,4]){
    const entered=Promise.withResolvers<void>(),pending=Promise.withResolvers<number>();
    const execution=run(source,{snapshot,bindings:{wait:declareHostOperation((input:number)=>{
      if(input===value){entered.resolve();return pending.promise;}return input+4;
    },"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing pending mapper");})]);
    try{snapshot=JSON.parse(await dump(execution));}
    finally{pending.resolve(value+4);expect(await execution).toMatchObject({ok:true,returnValue:[[7,8],2]});}
  }
  expect(await run(source,{snapshot,bindings:{wait:declareHostOperation((value:number)=>{
    expect(value).toBe(4);return 8;
  },"re-issue")}})).toMatchObject({ok:true,returnValue:[[7,8],2]});
});
