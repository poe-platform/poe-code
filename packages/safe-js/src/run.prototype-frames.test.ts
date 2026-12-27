import {expect,it} from "vitest";
import {declareHostOperation,dump,run,type RunSnapshot} from "./index.js";

async function checkpoint(source:string,expected:unknown,step:number,snapshot?:RunSnapshot):Promise<RunSnapshot>{
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((index:number)=>{
    if(index<step)throw new Error("Repeated completed prototype operation");
    if(index===step)entered.resolve();
  },"re-issue")}});
  await Promise.race([entered.promise,execution.then(result=>{throw new Error(`Finished before checkpoint: ${JSON.stringify(result)}`)})]);
  let saved:RunSnapshot;
  try{await execution.pause();saved=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  expect(await run(source,{snapshot:saved,bindings:{mark:declareHostOperation((index:number)=>{
    if(index<=step)throw new Error("Repeated completed prototype operation");
  },"re-issue")}})).toMatchObject({ok:true,returnValue:expected});
  return saved;
}

it.each(['Object','Reflect'].flatMap(owner=>['getPrototypeOf','setPrototypeOf','preventExtensions'].map(method=>({owner,method}))))(
  "retains $owner.$method trap lookup, call and target invariant checks",async({owner,method})=>{
  const source=`const prototype={};const object=Object.create(prototype);
    ${method==='preventExtensions'?'':'Object.preventExtensions(object);'}
    const target=new Proxy(object,{
      get isExtensible(){delete this.isExtensible;mark(3);return function(t){mark(4);return Reflect.isExtensible(t)}},
      get getPrototypeOf(){delete this.getPrototypeOf;mark(5);return function(t){mark(6);return Reflect.getPrototypeOf(t)}}
    });const proxy=new Proxy(target,{get ${method}(){delete this.${method};mark(1);return function(t,p){
      ${method==='preventExtensions'?'Reflect.preventExtensions(t);':''}mark(2);return ${method==='getPrototypeOf'?'prototype':'true'}
    }}});const result=${owner}.${method}(proxy${method==='setPrototypeOf'?',prototype':''});
    return ${method==='getPrototypeOf'?'result===prototype':owner==='Object'?'result===proxy':'result'}`;
  let saved:RunSnapshot|undefined;
  for(let step=1;step<=(method==='preventExtensions'?4:6);step++)saved=await checkpoint(source,true,step,saved);
});

it.each(['Object','Reflect'])('retains %s.setPrototypeOf completed target mutation',async owner=>{
  const source=`const prototype={};const target={};const proxy=new Proxy(target,{setPrototypeOf(t,p){
    if(Object.getPrototypeOf(t)===p)throw "Repeated mutation";Reflect.setPrototypeOf(t,p);mark(1);return true
  }});${owner}.setPrototypeOf(proxy,prototype);return Object.getPrototypeOf(target)===prototype`;
  await checkpoint(source,true,1);
});

it.each(['getPrototypeOf','setPrototypeOf','preventExtensions'])('retains Reflect.%s rejection after the target invariant callback',async method=>{
  const source=`const prototype={};const object=Object.create(prototype);
    ${method==='preventExtensions'?'':'Object.preventExtensions(object);'}
    const target=new Proxy(object,{isExtensible(t){mark(2);return Reflect.isExtensible(t)}});
    const proxy=new Proxy(target,{${method}(){mark(1);return ${method==='getPrototypeOf'?'{}':'true'}}});
    try{Reflect.${method}(proxy${method==='setPrototypeOf'?',{}':''});return false}catch(e){return e instanceof TypeError}`;
  let saved=await checkpoint(source,true,1);
  saved=await checkpoint(source,true,2,saved);
});

it.each(['getPrototypeOf','setPrototypeOf','preventExtensions'])('retains Reflect.%s after its own trap revokes the proxy',async method=>{
  const source=`const prototype={};const target={};const {proxy,revoke}=Proxy.revocable(target,{${method}(t,p){
    ${method==='preventExtensions'?'Reflect.preventExtensions(t);':''}
    revoke();mark(1);return ${method==='getPrototypeOf'?'prototype':'true'}
  }});const result=Reflect.${method}(proxy${method==='setPrototypeOf'?',prototype':''});
    return ${method==='getPrototypeOf'?'result===prototype':'result'}`;
  await checkpoint(source,true,1);
});

it.each(['Object','Reflect'].flatMap(owner=>['setPrototypeOf','preventExtensions'].map(method=>({owner,method}))))(
  'retains $owner.$method refusal without reading target invariants',async({owner,method})=>{
  const source=`const target=new Proxy({},{isExtensible(){throw "Unexpected invariant read"}});
    const proxy=new Proxy(target,{${method}(){mark(1);return false}});
    try{return ${owner}.${method}(proxy${method==='setPrototypeOf'?',null':''})===false}
    catch(e){return ${owner==='Object'} && e instanceof TypeError}`;
  await checkpoint(source,true,1);
});

it.each(['getPrototypeOf','setPrototypeOf','preventExtensions'])('retains Reflect.%s through a proxy without a trap',async method=>{
  const source=`const prototype={};const target={};const inner=new Proxy(target,{${method}(t,p){
    ${method==='preventExtensions'?'Reflect.preventExtensions(t);':''}
    mark(1);return ${method==='getPrototypeOf'?'prototype':'true'}
  }});const result=Reflect.${method}(new Proxy(inner,{}),${method==='setPrototypeOf'?'prototype':'undefined'});
    return ${method==='getPrototypeOf'?'result===prototype':'result'}`;
  await checkpoint(source,true,1);
});

it('delivers cancellation through a restored prototype getter',async()=>{
  const source=`const log=[];const proxy=new Proxy({}, {get getPrototypeOf(){delete this.getPrototypeOf;
    try{mark(1);log.push("normal")}catch(e){log.push(e.message)}finally{log.push("finally")}
    return ()=>null;
  }});return [Reflect.getPrototypeOf(proxy),log]`;
  const saved=await checkpoint(source,[null,['normal','finally']],1);
  const controller=new AbortController();controller.abort(new Error('stop'));
  expect(await run(source,{snapshot:saved,signal:controller.signal,bindings:{mark:()=>{throw new Error('Repeated getter')}}}))
    .toMatchObject({ok:true,returnValue:[null,['stop','finally']]});
});
