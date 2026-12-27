import {expect,it} from "vitest";
import {declareHostOperation,dump,run,type RunSnapshot} from "./index.js";

async function checkpoint(source:string,expected:unknown,step:number,snapshot?:RunSnapshot):Promise<RunSnapshot>{
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((index:number)=>{
    if(index<step)throw new Error("Repeated completed assignment work");
    if(index===step)entered.resolve();
  },"re-issue")}});
  await Promise.race([entered.promise,execution.then(result=>{throw new Error(`Finished before checkpoint: ${JSON.stringify(result)}`)})]);
  let saved:RunSnapshot;
  try{await execution.pause();saved=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  expect(await run(source,{snapshot:saved,bindings:{mark:declareHostOperation((index:number)=>{
    if(index<=step)throw new Error("Repeated completed assignment work");
  },"re-issue")}})).toMatchObject({ok:true,returnValue:expected});
  return saved;
}

it('retains assignment key conversion, set trap and target invariant reads',async()=>{
  const source=`const key={get [Symbol.toPrimitive](){delete this[Symbol.toPrimitive];mark(1);return function(){mark(2);return "a"}}};
    const target=new Proxy({a:0},{get getOwnPropertyDescriptor(){delete this.getOwnPropertyDescriptor;mark(5);
      return function(t,k){mark(6);return Reflect.getOwnPropertyDescriptor(t,k)}}});
    const proxy=new Proxy(target,{get set(){delete this.set;mark(3);return function(){mark(4);return true}}});
    return Reflect.set(proxy,key,7)`;
  let saved:RunSnapshot|undefined;
  for(let step=1;step<=6;step++)saved=await checkpoint(source,true,step,saved);
});

it.each([false,true])('retains a deleted setter and completed mutation with separate receiver %s',async separate=>{
  const source=`const target={sum:0,set a(v){delete target.a;this.sum+=v;mark(1)}};const receiver=${separate?'{sum:0}':'target'};
    return [Reflect.set(target,"a",7${separate?',receiver':''}),receiver.sum,Object.hasOwn(target,"a")]`;
  await checkpoint(source,[true,7,false],1);
});

it('retains receiver descriptor lookup and receiver definition',async()=>{
  const source=`const object={};const receiver=new Proxy(object,{
    get getOwnPropertyDescriptor(){delete this.getOwnPropertyDescriptor;mark(1);return function(t,k){mark(2);return Reflect.getOwnPropertyDescriptor(t,k)}},
    get defineProperty(){delete this.defineProperty;mark(3);return function(t,k,d){Reflect.defineProperty(t,k,d);mark(4);return true}}
  });return [Reflect.set({a:0},"a",7,receiver),object.a,Object.getOwnPropertyDescriptor(object,"a").enumerable]`;
  let saved:RunSnapshot|undefined;
  for(let step=1;step<=4;step++)saved=await checkpoint(source,[true,7,true],step,saved);
});

it('keeps the earlier writable check when a receiver trap changes the target',async()=>{
  const source=`const target={a:0};const receiver=new Proxy({},{getOwnPropertyDescriptor(){
    Object.defineProperty(target,"a",{writable:false});mark(1);return undefined
  }});return [Reflect.set(target,"a",7,receiver),target.a,receiver.a]`;
  await checkpoint(source,[true,0,7],1);
});

it('retains an inherited Proxy after its trap getter removes the prototype',async()=>{
  const source=`let target;const prototype=new Proxy({},{get set(){delete this.set;Object.setPrototypeOf(target,null);mark(1);
    return function(t,k,v,r){r.saved=v;mark(2);return true}
  }});target=Object.create(prototype);return [Reflect.set(target,"a",7),target.saved,Object.getPrototypeOf(target)===null]`;
  let saved=await checkpoint(source,[true,7,true],1);
  saved=await checkpoint(source,[true,7,true],2,saved);
});

it.each(['Uint8Array','BigInt64Array'])('retains direct %s assignment conversion',async constructor=>{
  const source=`const target=new ${constructor}(1);const value={get [Symbol.toPrimitive](){delete this[Symbol.toPrimitive];mark(1);
    return function(hint){if(hint!=="number")throw hint;mark(2);return ${constructor==='BigInt64Array'?'7n':'7'}}}};
    return [Reflect.set(target,"0",value),String(target[0])]`;
  let saved=await checkpoint(source,[true,'7'],1);
  saved=await checkpoint(source,[true,'7'],2,saved);
});

it('retains both numeric conversions for an array receiver length',async()=>{
  const source=`const receiver=[1,2,3];let calls=0;const value={get [Symbol.toPrimitive](){mark(++calls);
    return function(){mark(++calls);return 2}}};return [Reflect.set({},"length",value,receiver),receiver.length,calls]`;
  let saved:RunSnapshot|undefined;
  for(let step=1;step<=4;step++)saved=await checkpoint(source,[true,2,4],step,saved);
});

it.each([false,true])('retains assignment when conversion detaches a typed-array receiver (separate %s)',async separate=>{
  const source=`const target=new Uint8Array(1);const value={valueOf(){target.buffer.transfer();mark(1);return 7}};
    return [Reflect.set(${separate?'{}':'target'},"0",value${separate?',target':''}),target.length]`;
  await checkpoint(source,[true,0],1);
});

it.each(['call','apply','bound','forwarding proxy'])('retains a completed set-trap mutation through %s',async kind=>{
  const source=`const target={a:0};const proxy=new Proxy(target,{set(t,k,v){if(t[k]!==0)throw "Repeated write";t[k]=v;mark(1);return true}});
    const set=Reflect.set;const result=${kind==='call'?'set.call(null,proxy,"a",7)':kind==='apply'?'set.apply(null,[proxy,"a",7])':kind==='bound'?'set.bind(null,proxy)("a",7)':'set(new Proxy(proxy,{}),"a",7)'};
    return [result,target.a]`;
  await checkpoint(source,[true,7],1);
});

it('retains a set-trap refusal without reading target invariants',async()=>{
  const source=`const target=new Proxy({},{getOwnPropertyDescriptor(){throw "Unexpected descriptor"}});
    return Reflect.set(new Proxy(target,{set(){mark(1);return false}}),"a",7)`;
  await checkpoint(source,false,1);
});

it.each(['data','accessor'])('retains a rejected write to a protected %s target',async kind=>{
  const source=`const object={};Object.defineProperty(object,"a",${kind==='data'?'{value:0}':'{get:()=>0}'});
    const target=new Proxy(object,{getOwnPropertyDescriptor(t,k){mark(2);return Reflect.getOwnPropertyDescriptor(t,k)}});
    const proxy=new Proxy(target,{set(){mark(1);return true}});
    try{Reflect.set(proxy,"a",7);return false}catch(e){return e instanceof TypeError}`;
  let saved=await checkpoint(source,true,1);
  saved=await checkpoint(source,true,2,saved);
});

it.each(['data','accessor'])('retains a receiver %s descriptor that forbids the write',async kind=>{
  const source=`const object={};Object.defineProperty(object,"a",${kind==='data'?'{value:0}':'{get:()=>0}'});
    const receiver=new Proxy(object,{getOwnPropertyDescriptor(t,k){mark(1);return Reflect.getOwnPropertyDescriptor(t,k)},
      defineProperty(){throw "Unexpected definition"}});return Reflect.set({a:0},"a",7,receiver)`;
  await checkpoint(source,false,1);
});

it('keeps a primitive receiver while resuming a setter',async()=>{
  const source=`let received;const target={set a(v){"use strict";delete target.a;mark(1);received=[this,v]}};
    return [Reflect.set(target,"a",7,42),received]`;
  await checkpoint(source,[true,[42,7]],1);
});

it('retains the target when the set trap revokes its own proxy',async()=>{
  const source=`const target={a:0};const {proxy,revoke}=Proxy.revocable(target,{set(t,k,v){t[k]=v;revoke();mark(1);return true}});
    return [Reflect.set(proxy,"a",7),target.a]`;
  await checkpoint(source,[true,7],1);
});

it('delivers cancellation through a saved set trap',async()=>{
  const source=`const log=[];const proxy=new Proxy({},{set(t,k,v){t[k]=v;
    try{mark(1);log.push("normal")}catch(e){log.push(e.message)}finally{log.push("finally")}return true}});
    return [Reflect.set(proxy,"a",7),log]`;
  const saved=await checkpoint(source,[true,['normal','finally']],1);
  const controller=new AbortController();controller.abort(new Error('stop'));
  expect(await run(source,{snapshot:saved,signal:controller.signal,bindings:{mark:()=>{throw new Error('Repeated trap')}}}))
    .toMatchObject({ok:true,returnValue:[true,['stop','finally']]});
});

it.each(['Uint8Array','BigInt64Array'])('retains nested Proxy lookup during %s assignment conversion',async constructor=>{
  const source=`const target=new ${constructor}(1);const value=new Proxy({},{get get(){delete this.get;mark(1);return function(){mark(2);
    return ()=>${constructor==='BigInt64Array'?'7n':'7'}
  }}});return [Reflect.set(target,"0",value),String(target[0])]`;
  let saved=await checkpoint(source,[true,'7'],1);
  saved=await checkpoint(source,[true,'7'],2,saved);
});
