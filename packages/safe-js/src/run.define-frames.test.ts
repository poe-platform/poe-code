import {expect,it} from "vitest";
import {declareHostOperation,dump,run,type RunSnapshot} from "./index.js";

async function checkpoint(source:string,expected:unknown,step:number,snapshot?:RunSnapshot):Promise<RunSnapshot>{
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((index:number)=>{
    if(index<step)throw new Error("Repeated completed definition work");
    if(index===step)entered.resolve();
  },"re-issue")}});
  await Promise.race([entered.promise,execution.then(result=>{throw new Error(`Finished before checkpoint: ${JSON.stringify(result)}`)})]);
  let saved:RunSnapshot;
  try{await execution.pause();saved=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  expect(await run(source,{snapshot:saved,bindings:{mark:declareHostOperation((index:number)=>{
    if(index<=step)throw new Error("Repeated completed definition work");
  },"re-issue")}})).toMatchObject({ok:true,returnValue:expected});
  return saved;
}

it.each(['Object','Reflect'])('retains %s.defineProperty key and descriptor conversions',async owner=>{
  const source=`const target={};const key={get [Symbol.toPrimitive](){delete this[Symbol.toPrimitive];mark(1);return function(){mark(2);return "a"}}};
    const descriptor={get enumerable(){delete this.enumerable;mark(3);return true},get configurable(){delete this.configurable;mark(4);return true},
      get value(){delete this.value;mark(5);return 7},get writable(){delete this.writable;mark(6);return true}};
    const result=${owner}.defineProperty(target,key,descriptor);const d=Object.getOwnPropertyDescriptor(target,"a");
    return [${owner==='Object'?'result===target':'result'},d.value,d.enumerable,d.configurable,d.writable]`;
  let saved:RunSnapshot|undefined;
  for(let step=1;step<=6;step++)saved=await checkpoint(source,[true,7,true,true,true],step,saved);
});

it.each(['Object','Reflect'])('retains %s.defineProperty trap and target invariants',async owner=>{
  const source=`const object={a:7};const target=new Proxy(object,{
    get getOwnPropertyDescriptor(){delete this.getOwnPropertyDescriptor;mark(3);return function(t,k){mark(4);return Reflect.getOwnPropertyDescriptor(t,k)}},
    get isExtensible(){delete this.isExtensible;mark(5);return function(t){mark(6);return Reflect.isExtensible(t)}}
  });const proxy=new Proxy(target,{get defineProperty(){delete this.defineProperty;mark(1);return function(t,k,d){
    Reflect.defineProperty(t,k,d);mark(2);return true
  }}});const result=${owner}.defineProperty(proxy,"a",{value:9});return [${owner==='Object'?'result===proxy':'result'},object.a]`;
  let saved:RunSnapshot|undefined;
  for(let step=1;step<=6;step++)saved=await checkpoint(source,[true,9],step,saved);
});

it('keeps the original descriptor separate from the trap argument',async()=>{
  const source=`const target={};Object.defineProperty(target,"a",{value:7});let captured;
    const proxy=new Proxy(target,{defineProperty(t,k,d){if(captured)throw "Repeated trap";captured=d;d.value=99;mark(1);return true}});
    return [Reflect.defineProperty(proxy,"a",{value:7}),captured.value,target.a]`;
  await checkpoint(source,[true,99,7],1);
});

it.each(['Object','Reflect'])('retains both %s.defineProperty array-length conversions',async owner=>{
  const source=`const target=[1,2,3];let calls=0;const value={get [Symbol.toPrimitive](){mark(++calls);return function(hint){
    if(hint!=="number")throw hint;mark(++calls);return 2
  }}};const result=${owner}.defineProperty(target,"length",{value});return [${owner==='Object'?'result===target':'result'},target.length,calls]`;
  let saved:RunSnapshot|undefined;
  for(let step=1;step<=4;step++)saved=await checkpoint(source,[true,2,4],step,saved);
});

it.each(['Uint8Array','BigInt64Array'])('retains %s definition numeric conversion',async constructor=>{
  const source=`const target=new ${constructor}(1);const value={get [Symbol.toPrimitive](){delete this[Symbol.toPrimitive];mark(1);
    return function(hint){if(hint!=="number")throw hint;mark(2);return ${constructor==='BigInt64Array'?'7n':'7'}}}};
    return [Reflect.defineProperty(target,"0",{value}),String(target[0])]`;
  let saved=await checkpoint(source,[true,'7'],1);
  saved=await checkpoint(source,[true,'7'],2,saved);
});

it.each(['Object','Reflect'])('does not repeat %s.defineProperty validation after conversion detaches storage',async owner=>{
  const source=`const target=new Uint8Array(1);const value={valueOf(){target.buffer.transfer();mark(1);return 7}};
    const result=${owner}.defineProperty(target,"0",{value});return [${owner==='Object'?'result===target':'result'},target.length]`;
  await checkpoint(source,[true,0],1);
});

it('retains accessor identities in the input and saved target descriptor',async()=>{
  const source=`const get=()=>7;const set=v=>{};const object={};
    const descriptor={get get(){mark(1);return get},get set(){mark(2);return set},configurable:true};
    const target=new Proxy(object,{isExtensible(t){mark(4);return true}});
    const proxy=new Proxy(target,{defineProperty(t,k,d){Reflect.defineProperty(t,k,d);mark(3);return true}});
    Reflect.defineProperty(proxy,"a",descriptor);const result=Object.getOwnPropertyDescriptor(object,"a");
    return [result.get===get,result.set===set,object.a]`;
  let saved:RunSnapshot|undefined;
  for(let step=1;step<=4;step++)saved=await checkpoint(source,[true,true,7],step,saved);
});

it.each(['Uint8Array','BigInt64Array'])('retains nested Proxy trap lookup during %s element conversion',async constructor=>{
  const source=`const target=new ${constructor}(1);const value=new Proxy({},{get get(){delete this.get;mark(1);return function(){mark(2);
    return ()=>${constructor==='BigInt64Array'?'7n':'7'}
  }}});return [Reflect.defineProperty(target,"0",{value}),String(target[0])]`;
  let saved=await checkpoint(source,[true,'7'],1);
  saved=await checkpoint(source,[true,'7'],2,saved);
});

it.each(['Object','Reflect'])('retains %s.defineProperty refusal without inspecting target invariants',async owner=>{
  const source=`const target=new Proxy({},{getOwnPropertyDescriptor(){throw "Unexpected descriptor"}});
    const proxy=new Proxy(target,{defineProperty(){mark(1);return false}});
    try{return ${owner}.defineProperty(proxy,"a",{value:7})===false}catch(e){return ${owner==='Object'} && e instanceof TypeError}`;
  await checkpoint(source,true,1);
});

it('retains the rejection of a new property on a non-extensible target',async()=>{
  const source=`const target=new Proxy(Object.preventExtensions({}),{
    getOwnPropertyDescriptor(){mark(2);return undefined},isExtensible(){mark(3);return false}
  });const proxy=new Proxy(target,{defineProperty(){mark(1);return true}});
    try{Reflect.defineProperty(proxy,"a",{value:7});return false}catch(e){return e instanceof TypeError}`;
  let saved:RunSnapshot|undefined;
  for(let step=1;step<=3;step++)saved=await checkpoint(source,true,step,saved);
});

it('retains a trap result after it revokes its own proxy',async()=>{
  const source=`const target={};const {proxy,revoke}=Proxy.revocable(target,{defineProperty(t,k,d){Reflect.defineProperty(t,k,d);
    revoke();mark(1);return true}});return [Reflect.defineProperty(proxy,"a",{value:7}),target.a]`;
  await checkpoint(source,[true,7],1);
});

