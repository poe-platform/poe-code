import {expect,it} from "vitest";
import {declareHostOperation,dump,run} from "./index.js";

it.each(["done","value"].flatMap(property=>[
  {property,name:"for-of",body:"for(const value of source)return [value,events]"},
  {property,name:"spread",body:"return [[...source][0],events]"},
  {property,name:"destructuring",body:"const [value]=source;return [value,events]"},
  {property,name:"async-from-sync",body:"for await(const value of source)return [value,events]"},
  {property,name:"async iterator",async:true,body:"for await(const value of source)return [value,events]"},
  {property,name:"async delegation",body:"async function* f(){yield* source}return [(await f().next()).value,events]"}
]))("resumes forwarded Proxy $property getters in $name",async({property,body,async=false})=>{
  const source=`let calls=0;const events=[];const source={[Symbol.${async?"asyncIterator":"iterator"}](){return this},next(){
    if(calls++)return {done:true};return new Proxy({
      get done(){events.push("done");${property==="done"?'delete this.done;mark();':''}return false},
      get value(){events.push("value");${property==="value"?'delete this.value;mark();':''}return 7}
    },{})}};${body}`;
  const expected=[7,["done","value"]];
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error("Finished before checkpoint");})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{
    throw new Error("Repeated forwarded getter");
  },"re-issue")}})).toMatchObject({ok:true,returnValue:expected});
});

it.each(["nested","null trap","inherited","revoked receiver"])("retains forwarded getter receiver: %s",async kind=>{
  const source=`let result,revoke;const events=[];function finish(value){mark();return value}
    const target={done:false,get value(){events.push(this===result);delete this.value;${kind==="revoked receiver"?'revoke();':''}return finish(7)}};
    const pair=Proxy.revocable(target,{});revoke=pair.revoke;
    result=${kind==="nested"?'new Proxy(pair.proxy,{})':kind==="null trap"?'new Proxy(target,{get:null})':kind==="inherited"?'Object.create(pair.proxy)':'pair.proxy'};
    const source={[Symbol.iterator](){return this},next(){return result}};
    for(const value of source)return [value,events]`;
  const expected=[7,[true]];
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error("Finished before checkpoint");})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated getter");},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it.each([false,true])("checkpoints successive forwarded getters (async adapter=%s)",async async=>{
  const source=`const events=[];const source={[Symbol.iterator](){return this},next(){events.push("next");return new Proxy({
    get done(){events.push("done");delete this.done;mark(1);return false},
    get value(){events.push("value");delete this.value;mark(2);return 7}
  },{})}};for ${async?'await ':''}(const value of source)return [value,events]`;
  const expected=[7,["next","done","value"]];
  let snapshot;
  for(const step of [1,2]){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((value:number)=>{
      if(value<step)throw new Error("Repeated getter");
      if(value===step)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Finished before checkpoint");})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  }
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated getter");},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:expected});
});
