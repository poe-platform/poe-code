import {expect,it} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each([
  ["offset conversion", `let calls=0;const b=new ArrayBuffer(8);const v=new DataView(b,{valueOf(){calls++;return 2}});return [calls,v.byteOffset,v.byteLength,v.buffer===b];`, [1,2,6,true]],
  ["length conversion", `let log='';const v=new DataView(new ArrayBuffer(8),{valueOf(){log+='o';return 2}},{valueOf(){log+='l';return 3}});return [log,v.byteOffset,v.byteLength];`, ['ol',2,3]],
  ["new target prototype", `let log='';const parent=Object.create(Object.create(DataView.prototype));const target=new Proxy(function(){},{get(t,k,r){if(k==='prototype'){log+='p';return parent}return Reflect.get(t,k,r)}});const v=Reflect.construct(DataView,[new ArrayBuffer(8),{valueOf(){log+='o';return 2}},{valueOf(){log+='l';return 3}}],target);return [log,v.byteOffset,v.byteLength,Object.getPrototypeOf(v)===parent];`, ['olp',2,3,true]]
  ,["negative zero", `let log='';const v=new DataView(new ArrayBuffer(4),{valueOf(){log+='o';return -0.5}},{valueOf(){log+='l';return -0}});return [log,v.byteOffset,v.byteLength];`, ['ol',0,0]],
  ["derived view", `let calls=0;class V extends DataView{constructor(b){super(b,{valueOf(){calls++;return 1}},2);this.x=7}}const b=new ArrayBuffer(4);const v=new V(b);return [calls,v.byteOffset,v.byteLength,v.x,v instanceof V,v.buffer===b];`, [1,1,2,7,true,true]],
  ["shared backing identity", `let calls=0;const b=new SharedArrayBuffer(8);const v=new DataView(b,{valueOf(){calls++;return 2}},2);v.setUint8(0,9);return [calls,v.byteOffset,v.byteLength,v.buffer===b,new Uint8Array(b)[2]];`, [1,2,2,true,9]],
  ["resize during size conversion", `let log='';const b=new ArrayBuffer(8,{maxByteLength:16});const v=new DataView(b,2,{valueOf(){log+='l';b.resize(12);return 4}});b.resize(3);const short=v.byteLength;b.resize(8);return [log,short,v.byteLength,v.byteOffset];`, ['l',0,4,2]],
  ["tracking view", `const b=new ArrayBuffer(8,{maxByteLength:16});let calls=0;const v=new DataView(b,{valueOf(){calls++;return 2}});b.resize(12);return [calls,v.byteOffset,v.byteLength];`, [1,2,10]],
  ["detach before size conversion", `let log='',caught;const b=new ArrayBuffer(8);try{new DataView(b,{valueOf(){log+='o';b.transfer();return 2}},{valueOf(){log+='l';return 2}})}catch(e){caught=e.name}return [log,caught];`, ['o','TypeError']],
  ["range rejection before prototype", `let log='',caught;const target=new Proxy(function(){},{get(){log+='p';return DataView.prototype}});try{Reflect.construct(DataView,[new ArrayBuffer(4),2,{valueOf(){log+='l';return 3}}],target)}catch(e){caught=e.name}return [log,caught];`, ['l','RangeError']],
  ["detach during prototype lookup", `let calls=0,caught;const b=new ArrayBuffer(8);const target=new Proxy(function(){},{get(){calls++;b.transfer();return DataView.prototype}});try{Reflect.construct(DataView,[b,2,3],target)}catch(e){caught=e.name}return [calls,caught];`, [1,'TypeError']]
] as const)("retains DataView %s across one-step checkpoints",async(_name,source,returnValue)=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<220;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:"steps"})}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue});
});
