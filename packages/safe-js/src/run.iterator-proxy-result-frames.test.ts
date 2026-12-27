import {expect,it} from "vitest";
import {declareHostOperation,dump,run} from "./index.js";

it.each(["done","value"].flatMap(property=>[
  {property,name:"for-of",body:"for(const value of source)return [value,events]"},
  {property,name:"spread",body:"return [[...source][0],events]"},
  {property,name:"async-from-sync",body:"for await(const value of source)return [value,events]"},
  {property,name:"destructuring",body:"const [value]=source;return [value,events]"},
  {property,name:"async iterator",async:true,body:"for await(const value of source)return [value,events]"},
  {property,name:"async delegate",async:true,body:"async function* f(){yield* source}return [(await f().next()).value,events]"},
  {property,name:"async delegate from sync",body:"async function* f(){yield* source}return [(await f().next()).value,events]"}
]))("retains Proxy $property result traps in $name",async({property,body,async=false})=>{
  const source=`let calls=0;const events=[];const source={[Symbol.${async?"asyncIterator":"iterator"}](){return this},next(){
    if(calls++)return {done:true};return new Proxy({done:false,value:7},{get(target,key,receiver){
      events.push(key);if(key==="${property}"){delete this.get;mark()}
      return Reflect.get(target,key,receiver)
    }})}};${body}`;
  const expected=[7,[...(async?["then"]:[]),...(property==="done"?["done"]:["done","value"])]];
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,original.then(()=>{throw new Error("Finished before checkpoint");})]);
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{
    throw new Error("Repeated Proxy trap");
  },"re-issue")}})).toMatchObject({ok:true,returnValue:expected});
});

it.each(["done","value"])("checks frozen-target invariants after restoring a Proxy %s trap",async property=>{
  const source=`const events=[];const source={[Symbol.iterator](){return this},next(){
    return new Proxy(Object.freeze({done:false,value:7}),{get(target,key,receiver){
      if(key==="${property}"){events.push(key);delete this.get;mark();return ${property==="done"?'true':'9'}}
      return Reflect.get(target,key,receiver)
    }})}};try{for(const value of source)return "missed"}catch(error){return [error instanceof TypeError,events]}`;
  const expected=[true,[property]];
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,original.then(()=>{throw new Error("Finished before checkpoint");})]);
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated Proxy trap");},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it.each([false,true].flatMap(tail=>[
  {tail,name:"for-of",body:"for(const value of source)return [value,events,calls]"},
  {tail,name:"spread",body:"return [[...source][0],events,calls]"},
  {tail,name:"async-from-sync",body:"for await(const value of source)return [value,events,calls]"},
  {tail,name:"destructuring",body:"const [value]=source;return [value,events,calls]"}
]))("retains successive result traps in $name (tail=$tail)",async({tail,name,body})=>{
  const source=`const events=[];let calls=0;function finish(value,step){mark(step);return value}
    const source={[Symbol.iterator](){return this},next(){if(calls++)return {done:true};return new Proxy({done:false,value:7},{
      get(target,key,receiver){events.push(key);if(key==="value")delete this.get;
        ${tail?'return finish(Reflect.get(target,key,receiver),key==="done"?1:2)':'mark(key==="done"?1:2);return Reflect.get(target,key,receiver)'}
      }
    })}};${body}`;
  const expected=[7,["done","value"],name==="spread"?2:1];
  let snapshot;
  for(const step of [1,2]){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((value:number)=>{
      if(value<step)throw new Error("Repeated Proxy work");
      if(value===step)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Finished before checkpoint");})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  }
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated Proxy trap");},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it.each(["revoked","inherited","nested target","getterless"])("retains captured Proxy targets and checks: %s",async kind=>{
  const source=`const events=[];let revoke;const target=${kind==="getterless"?'Object.defineProperty({done:false},"value",{get:undefined,configurable:false})':'{done:false,value:7}'};
    const checked=${kind==="nested target"?'new Proxy(target,{getOwnPropertyDescriptor(target,key){events.push("descriptor:"+key);return Reflect.getOwnPropertyDescriptor(target,key)}})':'target'};
    const result=Proxy.revocable(checked,{get(target,key,receiver){
      events.push(key);if(key==="value"){${kind==="revoked"?'revoke();':''}delete this.get;mark();return 7}
      return Reflect.get(target,key,receiver)
    }});revoke=result.revoke;
    const source={[Symbol.iterator](){return this},next(){return ${kind==="inherited"?'Object.create(result.proxy)':'result.proxy'}}};
    try{for(const value of source)return [value,events]}catch(error){return [error instanceof TypeError,events]}`;
  const expected=[kind==="getterless"?true:7,kind==="nested target"?["done","descriptor:done","value","descriptor:value"]:["done","value"]];
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,original.then(()=>{throw new Error("Finished before checkpoint");})]);
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated Proxy trap");},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it.each(["done","value"].flatMap(property=>[
  {property,name:"for-of",body:"for(const value of source){}",closes:0},
  {property,name:"spread",body:"[...source]",closes:0},
  {property,name:"destructuring",body:"const [value]=source",closes:0},
  {property,name:"async-from-sync",body:"for await(const value of source){}",closes:1}
]))("preserves thrown identity and cleanup from Proxy $property in $name",async({property,body,closes})=>{
  const source=`let closes=0;const reason={};const source={[Symbol.iterator](){return this},next(){
    return new Proxy({done:false,value:7},{get(target,key,receiver){
      if(key==="${property}"){delete this.get;mark();throw reason}return Reflect.get(target,key,receiver)
    }})},return(){closes++;return {done:true}}};try{${body};return "missed"}catch(error){return [error===reason,closes]}`;
  const expected=[true,closes];
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error("Finished before checkpoint");})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated Proxy trap");},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:expected});
});
