import {expect,it} from "vitest";
import {declareHostOperation,dump,run,type RunSnapshot} from "./index.js";

it.each(['Object.values','Object.entries'])("enumerates %s primitive strings by UTF-16 index",async operation=>{
  expect(await run(`Object.defineProperty(String.prototype,"0",{get(){throw "inherited getter"}});
    return [${operation}("A😀"),${operation}(""),${operation}(42),${operation}(true),${operation}(1n),${operation}(Symbol())]`))
    .toMatchObject({ok:true,returnValue:[operation==='Object.values'?['A','\ud83d','\ude00']:[['0','A'],['1','\ud83d'],['2','\ude00']],[],[],[],[],[]]});
});

async function checkpoint(source:string,expected:unknown,step:number,snapshot?:RunSnapshot):Promise<RunSnapshot>{
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((index:number)=>{
    if(index<step)throw new Error("Repeated completed reflection work");
    if(index===step)entered.resolve();
  },"re-issue")}});
  await Promise.race([entered.promise,execution.then(result=>{throw new Error(`Finished before checkpoint: ${JSON.stringify(result)}`)})]);
  let saved:RunSnapshot;
  try{await execution.pause();saved=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  expect(await run(source,{snapshot:saved,bindings:{mark:declareHostOperation((index:number)=>{
    if(index<=step)throw new Error("Repeated completed reflection work");
  },"re-issue")}})).toMatchObject({ok:true,returnValue:expected});
  return saved;
}

it.each(['Object.keys','Object.values','Object.entries','Object.getOwnPropertyNames','Object.getOwnPropertySymbols','Object.getOwnPropertyDescriptors','Reflect.ownKeys'])("retains %s ownKeys getter, trap and array-like result",async operation=>{
  const source=`const target={a:7};const proxy=new Proxy(target, {get ownKeys(){delete this.ownKeys;mark(1);return function(){mark(2);
    return {get length(){delete this.length;mark(3);return 1},get 0(){delete this[0];mark(4);return "a"}}}}});
    const result=${operation}(proxy);return ${operation==='Object.getOwnPropertyDescriptors'?'result.a.value':'result'}`;
  const expected=operation==='Object.values'?[7]:operation==='Object.entries'?[['a',7]]:operation==='Object.getOwnPropertySymbols'?[]:operation==='Object.getOwnPropertyDescriptors'?7:['a'];
  let saved:RunSnapshot|undefined;
  for(let step=1;step<=4;step++)saved=await checkpoint(source,expected,step,saved);
});

it.each(['Object.keys','Object.values','Object.entries','Object.getOwnPropertyDescriptors'])("retains %s enumeration progress and completed values",async operation=>{
  const source=`const proxy=new Proxy({a:7,b:8}, {
    getOwnPropertyDescriptor(target,key){mark(key==="a"?1:3);return {enumerable:true,configurable:true,value:target[key],writable:true}},
    get(target,key){mark(key==="a"?2:4);return target[key]}
  });const result=${operation}(proxy);return ${operation==='Object.getOwnPropertyDescriptors'?'[result.a.value,result.b.value]':'result'}`;
  const expected=operation==='Object.keys'?['a','b']:operation==='Object.entries'?[['a',7],['b',8]]:[7,8];
  let saved:RunSnapshot|undefined;
  for(const step of operation==='Object.keys'||operation==='Object.getOwnPropertyDescriptors'?[1,3]:[1,2,3,4])saved=await checkpoint(source,expected,step,saved);
});

it.each(['Object.hasOwn','Object.getOwnPropertyDescriptor','Reflect.getOwnPropertyDescriptor','Reflect.get','Reflect.has'])("retains %s property-key conversion",async operation=>{
  const source=`const key={get [Symbol.toPrimitive](){delete this[Symbol.toPrimitive];mark(1);return function(hint){mark(2);if(hint!=="string")throw hint;return "a"}}};
    const result=${operation}({a:7},key);return ${operation.includes('Descriptor')?'result.value':'result'}`;
  const expected=operation==='Object.hasOwn'||operation==='Reflect.has'?true:7;
  let saved=await checkpoint(source,expected,1);
  saved=await checkpoint(source,expected,2,saved);
});

it.each(['Object.hasOwn','Object.getOwnPropertyDescriptor','Reflect.getOwnPropertyDescriptor'])("retains %s descriptor trap and conversion",async operation=>{
  const source=`const proxy=new Proxy({a:7},{get getOwnPropertyDescriptor(){delete this.getOwnPropertyDescriptor;mark(1);return function(){mark(2);return {
    get enumerable(){delete this.enumerable;mark(3);return true},get configurable(){delete this.configurable;mark(4);return true},get value(){delete this.value;mark(5);return 7}
  }}}});const result=${operation}(proxy,"a");return ${operation==='Object.hasOwn'?'result':'result.value'}`;
  let saved:RunSnapshot|undefined;
  for(let step=1;step<=5;step++)saved=await checkpoint(source,operation==='Object.hasOwn'?true:7,step,saved);
});

it.each(['Object.isExtensible','Reflect.isExtensible'])("retains %s nested target invariants",async operation=>{
  const source=`const target=new Proxy({}, {isExtensible(){mark(3);return true}});
    const proxy=new Proxy(target,{get isExtensible(){delete this.isExtensible;mark(1);return function(){mark(2);return true}}});return ${operation}(proxy)`;
  let saved:RunSnapshot|undefined;
  for(let step=1;step<=3;step++)saved=await checkpoint(source,true,step,saved);
});

it.each(['get','has'])("retains Reflect.%s trap and target invariant callbacks",async operation=>{
  const source=`const target=new Proxy({a:7},{
    get getOwnPropertyDescriptor(){delete this.getOwnPropertyDescriptor;mark(3);return function(){mark(4);return {value:7,enumerable:true,configurable:true,writable:true}}},
    isExtensible(){mark(5);return true}
  });const proxy=new Proxy(target,{get ${operation}(){delete this.${operation};mark(1);return function(){mark(2);return ${operation==='get'?7:false}}}});
  return Reflect.${operation}(proxy,"a")`;
  let saved:RunSnapshot|undefined;
  for(let step=1;step<=(operation==='get'?4:5);step++)saved=await checkpoint(source,operation==='get'?7:false,step,saved);
});

it("retains Reflect.get's deleted accessor and explicit receiver",async()=>{
  const source=`const object={get a(){delete object.a;mark(1);return this.value}};return Reflect.get(object,"a",{value:7})`;
  await checkpoint(source,7,1);
});

it.each(['Object.values','Object.entries'])("retains %s completed value identity and skips a deleted later property",async operation=>{
  const source=`const first={};const object={get a(){delete this.a;mark(1);return first},get b(){delete this.c;mark(2);return first},c:9};
    const values=${operation}(object);return ${operation==='Object.values'?'[values.length,values[0]===first,values[0]===values[1]]':'[values.length,values[0][1]===first,values[0][1]===values[1][1]]'}`;
  let saved=await checkpoint(source,[2,true,true],1);
  saved=await checkpoint(source,[2,true,true],2,saved);
});

it("retains nested reflection calls inside iterator callbacks",async()=>{
  const source=`return [1].values().map(()=>Object.values({get a(){return Reflect.get({get a(){delete this.a;mark(1);return 7}},"a")}})).toArray()`;
  await checkpoint(source,[[7]],1);
});

it("delivers cancellation through a restored reflection getter",async()=>{
  const source=`const log=[];const object={get a(){try{mark(1);log.push("missed")}catch(e){log.push(e.message)}finally{log.push("finally")}return 7}};
    return [Object.values(object),log]`;
  const saved=await checkpoint(source,[[7],['missed','finally']],1);
  const controller=new AbortController();controller.abort(new Error('stop'));
  expect(await run(source,{snapshot:saved,signal:controller.signal,bindings:{mark:()=>{throw new Error('Repeated getter')}}}))
    .toMatchObject({ok:true,returnValue:[[7],['stop','finally']]});
});

it.each(['call','apply','bound','reflect'])("retains borrowed Object.values through %s",async invocation=>{
  const source=`const values=Object.values;const object={get a(){delete this.a;mark(1);return 7}};
    return ${invocation==='call'?'values.call(null,object)':invocation==='apply'?'values.apply(null,[object])':invocation==='bound'?'values.bind(null)(object)':'Reflect.apply(values,null,[object])'}`;
  await checkpoint(source,[7],1);
});

it("retains descriptor accessor identity without calling it",async()=>{
  const source=`const get=function(){throw "called accessor"};const proxy=new Proxy({a:1},{getOwnPropertyDescriptor(){mark(1);return {get,enumerable:true,configurable:true}}});
    const descriptor=Object.getOwnPropertyDescriptors(proxy).a;return [descriptor.get===get,descriptor.set===undefined]`;
  await checkpoint(source,[true,true],1);
});
