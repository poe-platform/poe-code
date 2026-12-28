import {expect,it} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each([
  ['length conversion',`let calls=0;const b=new SharedArrayBuffer({valueOf(){calls++;return 2}});return [calls,b.byteLength];`,[1,2]],
  ['capacity getter and conversion',`let log='';const b=new SharedArrayBuffer(2,{get maxByteLength(){log+='g';return {valueOf(){log+='m';return 8}}}});return [log,b.byteLength,b.maxByteLength,b.growable];`,['gm',2,8,true]],
  ['custom new target',`let log='';const target=new Proxy(function(){},{get(t,k,r){if(k==='prototype')log+='p';return Reflect.get(t,k,r)}});const b=Reflect.construct(SharedArrayBuffer,[{valueOf(){log+='n';return 2}}],target);return [log,new Uint8Array(b).length,Object.getPrototypeOf(b)===target.prototype];`,['np',2,true]],
  ['negative zero inputs',`let log='';const b=new SharedArrayBuffer({valueOf(){log+='l';return -0.5}},{get maxByteLength(){log+='g';return {valueOf(){log+='m';return -0}}}});return [log,b.byteLength,b.maxByteLength,b.growable];`,['lgm',0,0,true]],
  ['derived constructor and shared view',`let calls=0;class B extends SharedArrayBuffer{constructor(){super({valueOf(){calls++;return 2}},{maxByteLength:8})}}const b=new B();const view=new Uint8Array(b);view[0]=7;b.grow(4);return [calls,b instanceof B,b.byteLength,view.length,view[0],view[3]];`,[1,true,4,4,7,0]],
  ['deep prototype installation',`let log='';const parent=Object.create(Object.create(Object.create(null)));const target=new Proxy(function(){},{get(t,k,r){if(k==='prototype'){log+='p';return parent}return Reflect.get(t,k,r)}});const b=Reflect.construct(SharedArrayBuffer,[{valueOf(){log+='n';return 2}}],target);return [log,Object.getPrototypeOf(b)===parent,new Uint8Array(b).length];`,['np',true,2]],
  ['abrupt capacity conversion',`let calls=0,caught;try{new SharedArrayBuffer(2,{maxByteLength:{valueOf(){calls++;throw 7}}})}catch(e){caught=e}return [calls,caught];`,[1,7]],
  ['invalid capacity before prototype lookup',`let log='',caught;const target=new Proxy(function(){},{get(t,k,r){log+='p';return Reflect.get(t,k,r)}});try{Reflect.construct(SharedArrayBuffer,[2,{get maxByteLength(){log+='g';return 1}}],target)}catch(e){caught=e.name}return [log,caught];`,['g','RangeError']]
] as const)('retains SharedArrayBuffer %s across one-step checkpoints',async(_name,source,returnValue)=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<200;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:'steps'})}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue});
});
