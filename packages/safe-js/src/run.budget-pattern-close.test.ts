import {expect, it} from "vitest";
import {Budget, dump, restore, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "proxy close invariant", source: "const log=[];const target=new Proxy({},{getOwnPropertyDescriptor(t,k){log.push('descriptor');return Reflect.getOwnPropertyDescriptor(t,k)}});const it=Object.create(new Proxy(target,{get(t,k,r){if(k==='return'){log.push('trap');return function(){log.push('close');return {}}}return Reflect.get(t,k,r)}}));it[Symbol.iterator]=function(){return this};it.next=function(){return {value:42,done:false}};const [x]=it;return [x,log]", expected: [42,["trap","descriptor","close"]]},
  {name: "proxy return trap", source: "const log=[];const it=Object.create(new Proxy({},{get(t,k,r){if(k==='return'){log.push('trap');return function(){log.push('close');return {}}}return Reflect.get(t,k,r)}}));it[Symbol.iterator]=function(){return this};it.next=function(){return {value:42,done:false}};const [x]=it;return [x,log]", expected: [42,["trap","close"]]},
  {name: "parameter close", source: "const log=[];const it=Object.create({get return(){log.push('get');return function(){log.push('close');return {}}}});it[Symbol.iterator]=function(){return this};it.next=function(){return {value:42,done:false}};function f([x]){return x}return [f(it),log]", expected: [42,["get","close"]]},
  {name: "async function close", source: "const log=[];const it=Object.create({get return(){log.push('get');return function(){log.push('close');return {}}}});it[Symbol.iterator]=function(){return this};it.next=function(){return {value:42,done:false}};async function f(){const [x]=it;return x}return [await f(),log]", expected: [42,["get","close"]]},
  {name: "called function close", source: "function f(){let out=[];for(const [c] in {ab:1})out.push(c);return out}return f()", expected: ["a"]},
  {name: "inherited return getter", source: "const log=[];const base={get return(){log.push('get');return function(){log.push(this===it?'close':'wrong');return {}}}};const it=Object.create(base);it[Symbol.iterator]=function(){return this};it.next=function(){return {value:7,done:false}};const [x]=it;return [x,log];", expected: [7,["get","close"]]},
  {name: "throwing return getter", source: "let gets=0;const it={[Symbol.iterator](){return this},next(){return {value:1,done:false}},get return(){gets++;throw 'close'}};try{const [x]=it;}catch(e){return [e,gets]}", expected: ["close",1]},
  {name: "original throw during close", source: "const log=[];const it={[Symbol.iterator](){return this},next(){return {done:false,value:undefined}},get return(){log.push('get');return function(){log.push('close');throw 'close'}}};function fail(){throw 'original'}try{const [x=fail()]=it;}catch(e){return [e,log]}", expected: ["original",["get","close"]]},
  {name: "destructuring binding", source: "let out=[];for(const [c] in {ab:1,cd:2})out.push(c);return out;", expected: ["a","c"]}
].flatMap(test => [1,2].map(steps => ({...test,steps}))))("retains $name across $steps-step slices", async ({source, expected, steps}) => {
  expect(await run(source)).toMatchObject({ok:true,returnValue:expected});
  let snapshot: RunSnapshot | undefined;
  let result;
  for (let slice=0; slice<160; slice++) {
    const execution=run(source,{snapshot,budget:new Budget({maxSteps:steps})});
    try { result=await execution; break; }
    catch(error) {expect(error,String(error)).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});

it("does not reissue an opaque native failure inside a close getter",async()=>{
  const source="let calls=0;const it={[Symbol.iterator](){return this},next(){return {value:1,done:false}},get return(){calls++;if(calls===1)JSON.parse('[1,2,3,4,5]');return function(){return {}}}};const [x]=it;return calls;";
  let snapshot:RunSnapshot|undefined;
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({code:"budgetExceeded",budget:"steps"});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    if(snapshot?.execution===undefined)return;
  }
  throw new Error("No opaque native failure encountered.");
});

it("retains a proxy handler getter during iterator close",async()=>{
  const source="let gets=0;const handler={get get(){gets++;let a=1+2;let b=a+3;return function(t,k,r){if(k==='return')return function(){return {}};return Reflect.get(t,k,r)}}};const it=Object.create(new Proxy({},handler));it[Symbol.iterator]=function(){return this};it.next=function(){return {value:42,done:false}};const [x]=it;return [x,gets]";
  expect(await run(source)).toMatchObject({ok:true,returnValue:[42,1]});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<40;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:5})});
    try{result=await task;break;}catch(error){expect(error,String(error)).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:[42,1]});
});

it("validates a retained close lookup before restoring it",async()=>{
  const source="const it=Object.create(Object.create({return(){return {}}}));it[Symbol.iterator]=function(){return this};it.next=function(){return {value:1,done:false}};const [x]=it;return x";
  let snapshot:RunSnapshot|undefined;
  for(let slice=0;slice<70;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({code:'budgetExceeded',budget:'steps'});
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    const heap=snapshot!.heap as Record<string,any>;
    const state=Object.values(heap).flatMap(node=>Object.values(node.expressionStates??{})).find((state:any)=>state.kind==='array-pattern'&&state.closeProperty!==undefined&&state.call===undefined) as any;
    if(state===undefined)continue;
    expect(()=>restore(snapshot!,{source})).not.toThrow();
    heap[state.closeProperty.id].entries={phase:'accessor',result:123};
    expect(()=>restore(snapshot!,{source})).toThrow();
    return;
  }
  throw new Error('No close lookup checkpoint');
});
