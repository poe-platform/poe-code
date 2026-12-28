import {expect,it} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each([
  ["length coercion", `let calls=0;const b=new ArrayBuffer({valueOf(){calls++;return 2}});return [calls,b.byteLength];`, [1,2]],
  ["maximum accessor and conversion", `let log='';const b=new ArrayBuffer(2,{get maxByteLength(){log+='g';return {valueOf(){log+='v';return 8}}}});return [log,b.byteLength,b.maxByteLength];`, ['gv',2,8]],
  ["new target prototype", `let log='';const target=new Proxy(function(){},{get(t,k,r){if(k==='prototype')log+='p';return Reflect.get(t,k,r)}});const b=Reflect.construct(ArrayBuffer,[{valueOf(){log+='n';return 2}}],target);return [log,new Uint8Array(b).length,Object.getPrototypeOf(b)===target.prototype];`, ['np',2,true]],
  ["negative zero inputs", `let log='';const b=new ArrayBuffer({valueOf(){log+='l';return -0.5}},{get maxByteLength(){log+='g';return {valueOf(){log+='m';return -0}}}});return [log,b.byteLength,b.maxByteLength,b.resizable];`, ['lgm',0,0,true]],
  ["abrupt maximum conversion", `let calls=0,caught;try{new ArrayBuffer(2,{maxByteLength:{valueOf(){calls++;throw 7}}})}catch(e){caught=e}return [calls,caught];`, [1,7]],
  ["derived constructor", `let calls=0;class B extends ArrayBuffer{constructor(){super({valueOf(){calls++;return 2}},{maxByteLength:8});this.x=7}}const b=new B();return [calls,b.byteLength,b.maxByteLength,b.x,b instanceof B];`, [1,2,8,7,true]],
  ["deep selected prototype", `let log='';const parent=Object.create(Object.create(Object.create(null)));const target=new Proxy(function(){},{get(t,k,r){if(k==='prototype'){log+='p';return parent}return Reflect.get(t,k,r)}});const b=Reflect.construct(ArrayBuffer,[{valueOf(){log+='n';return 2}}],target);return [log,Object.getPrototypeOf(b)===parent,new Uint8Array(b).length];`, ['np',true,2]],
  ["undefined maximum", `let calls=0;const b=new ArrayBuffer(2,{get maxByteLength(){calls++;return undefined}});return [calls,b.byteLength,b.resizable];`, [1,2,false]],
  ["invalid maximum before prototype lookup", `let log='',caught;const target=new Proxy(function(){},{get(t,k,r){log+='p';return Reflect.get(t,k,r)}});try{Reflect.construct(ArrayBuffer,[2,{get maxByteLength(){log+='g';return 1}}],target)}catch(e){caught=e.name}return [log,caught];`, ['g','RangeError']]
] as const)("retains ArrayBuffer %s across one-step checkpoints",async(_name,source,returnValue)=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<180;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:"steps"})}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue});
});
