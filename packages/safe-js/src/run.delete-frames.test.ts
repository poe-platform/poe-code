import {expect,it} from "vitest";
import {declareHostOperation,dump,run,type RunSnapshot} from "./index.js";

async function checkpoint(source:string,expected:unknown,step:number,snapshot?:RunSnapshot):Promise<RunSnapshot>{
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((index:number)=>{
    if(index<step)throw new Error("Repeated completed deletion work");
    if(index===step)entered.resolve();
  },"re-issue")}});
  await Promise.race([entered.promise,execution.then(result=>{throw new Error(`Finished before checkpoint: ${JSON.stringify(result)}`)})]);
  let saved:RunSnapshot;
  try{await execution.pause();saved=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  expect(await run(source,{snapshot:saved,bindings:{mark:declareHostOperation((index:number)=>{
    if(index<=step)throw new Error("Repeated completed deletion work");
  },"re-issue")}})).toMatchObject({ok:true,returnValue:expected});
  return saved;
}

it('retains deletion key conversion, trap lookup, result and both target invariant checks',async()=>{
  const source=`const key={get [Symbol.toPrimitive](){delete this[Symbol.toPrimitive];mark(1);return function(){mark(2);return "a"}}};
    const target=new Proxy({a:7},{
      get getOwnPropertyDescriptor(){delete this.getOwnPropertyDescriptor;mark(5);return function(t,k){mark(6);return Reflect.getOwnPropertyDescriptor(t,k)}},
      get isExtensible(){delete this.isExtensible;mark(7);return function(t){mark(8);return Reflect.isExtensible(t)}}
    });const proxy=new Proxy(target,{get deleteProperty(){delete this.deleteProperty;mark(3);return function(){mark(4);return true}}});
    return Reflect.deleteProperty(proxy,key)`;
  let saved:RunSnapshot|undefined;
  for(let step=1;step<=8;step++)saved=await checkpoint(source,true,step,saved);
});

it.each(['protected','nonextensible'])('retains the %s target invariant rejection',async mode=>{
  const source=`const object={};Object.defineProperty(object,"a",{value:1,configurable:${mode==='nonextensible'}});
    ${mode==='nonextensible'?'Object.preventExtensions(object);':''}
    const target=new Proxy(object,{getOwnPropertyDescriptor(t,k){mark(2);return Reflect.getOwnPropertyDescriptor(t,k)},
      isExtensible(t){mark(3);return Reflect.isExtensible(t)}});
    const proxy=new Proxy(target,{deleteProperty(){mark(1);return true}});
    try{Reflect.deleteProperty(proxy,"a");return false}catch(e){return e instanceof TypeError}`;
  let saved:RunSnapshot|undefined;
  for(let step=1;step<=(mode==='protected'?2:3);step++)saved=await checkpoint(source,true,step,saved);
});

it.each(['call','apply','bound','forwarding proxy'])('retains completed deletion through %s',async kind=>{
  const source=`const target={a:7};const proxy=new Proxy(target,{deleteProperty(t,k){if(!Object.hasOwn(t,k))throw "Repeated deletion";
    delete t[k];mark(1);return true}});const remove=Reflect.deleteProperty;
    const result=${kind==='call'?'remove.call(null,proxy,"a")':kind==='apply'?'remove.apply(null,[proxy,"a"])':kind==='bound'?'remove.bind(null,proxy)("a")':'remove(new Proxy(proxy,{}),"a")'};
    return [result,Object.hasOwn(target,"a")]`;
  await checkpoint(source,[true,false],1);
});

it('retains deletion after its trap revokes the proxy',async()=>{
  const source=`const target={a:1};const {proxy,revoke}=Proxy.revocable(target,{deleteProperty(t,k){delete t[k];revoke();mark(1);return true}});
    return [Reflect.deleteProperty(proxy,"a"),Object.hasOwn(target,"a")]`;
  await checkpoint(source,[true,false],1);
});

it('returns a refusal without reading the target descriptor',async()=>{
  const source=`const target=new Proxy({},{getOwnPropertyDescriptor(){throw "Unexpected descriptor"}});
    return Reflect.deleteProperty(new Proxy(target,{deleteProperty(){mark(1);return false}}),"a")`;
  await checkpoint(source,false,1);
});

it('preserves an undefined exception from a deletion trap',async()=>{
  const source=`try{Reflect.deleteProperty(new Proxy({},{deleteProperty(){mark(1);throw undefined}}),"a");return false}catch(e){return e===undefined}`;
  await checkpoint(source,true,1);
});

it('retains a fresh symbol key and its completed deletion',async()=>{
  const source=`const symbol=Symbol("key");const key={get [Symbol.toPrimitive](){delete this[Symbol.toPrimitive];mark(1);return ()=>symbol}};
    const target={[symbol]:7};const proxy=new Proxy(target,{deleteProperty(t,k){if(k!==symbol || !Object.hasOwn(t,k))throw "Repeated deletion";
    delete t[k];mark(2);return true}});return [Reflect.deleteProperty(proxy,key),Object.hasOwn(target,symbol)]`;
  let saved=await checkpoint(source,[true,false],1);
  saved=await checkpoint(source,[true,false],2,saved);
});

it('uses the descriptor already checked before an extensibility callback changes it',async()=>{
  const source=`const object={a:7};const target=new Proxy(object,{isExtensible(t){Object.defineProperty(t,"a",{configurable:false});mark(1);return true}});
    return Reflect.deleteProperty(new Proxy(target,{deleteProperty(){return true}}),"a")`;
  await checkpoint(source,true,1);
});

it('delivers cancellation through the saved deletion trap',async()=>{
  const source=`const log=[];const proxy=new Proxy({a:7},{deleteProperty(t,k){if(!Object.hasOwn(t,k))throw "Repeated deletion";delete t[k];
    try{mark(1);log.push("normal")}catch(e){log.push(e.message)}finally{log.push("finally")}return true}});
    return [Reflect.deleteProperty(proxy,"a"),log]`;
  const saved=await checkpoint(source,[true,['normal','finally']],1);
  const controller=new AbortController();controller.abort(new Error('stop'));
  expect(await run(source,{snapshot:saved,signal:controller.signal,bindings:{mark:()=>{throw new Error('Repeated trap')}}}))
    .toMatchObject({ok:true,returnValue:[true,['stop','finally']]});
});
