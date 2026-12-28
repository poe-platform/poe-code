import {expect,it} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each([
  ['plain byte copy',`const b=new Uint8Array([7,8,9]);const c=b.buffer.slice(1);const v=new Uint8Array(c);return [v.length,v[0],v[1]];`,[2,8,9]],
  ['start and end conversion',`let log='';const b=new ArrayBuffer(4);const c=b.slice({valueOf(){log+='s';return 1}},{valueOf(){log+='e';return 3}});return [log,c.byteLength];`,['se',2]],
  ['species lookup and construction',`let log='';const b=new ArrayBuffer(4);b.constructor={get [Symbol.species](){log+='g';return function(n){log+='c';return new ArrayBuffer(n)}}};const c=b.slice(1,3);return [log,c.byteLength];`,['gc',2]],
  ['negative zero boundaries',`let log='';const b=new Uint8Array([7,8]);const c=b.buffer.slice({valueOf(){log+='s';return -0.5}},{valueOf(){log+='e';return 1}});return [log,new Uint8Array(c)[0]];`,['se',7]],
  ['detachment during start',`let log='',caught;const b=new ArrayBuffer(4);try{b.slice({valueOf(){log+='s';b.transfer();return 1}},{valueOf(){log+='e';return 3}})}catch(e){caught=e.name}return [log,caught,b.detached];`,['se','TypeError',true]],
  ['shrink during end',`const a=new Uint8Array(new ArrayBuffer(4,{maxByteLength:8}));a[0]=7;a[1]=8;a[2]=9;const c=a.buffer.slice(1,{valueOf(){a.buffer.resize(2);return 4}});const v=new Uint8Array(c);return [v.length,v[0],v[1],v[2]];`,[3,8,0,0]],
  ['grow during start retains original length',`const b=new ArrayBuffer(2,{maxByteLength:8});const c=b.slice({valueOf(){b.resize(6);return 0}});return [b.byteLength,c.byteLength];`,[6,2]],
  ['abrupt end conversion',`let calls=0,caught;const b=new ArrayBuffer(4);try{b.slice(0,{valueOf(){calls++;throw 7}})}catch(e){caught=e}return [calls,caught];`,[1,7]],
  ['abrupt species getter',`let calls=0,caught;const b=new ArrayBuffer(4);b.constructor={get [Symbol.species](){calls++;throw 7}};try{b.slice(0)}catch(e){caught=e}return [calls,caught];`,[1,7]],
  ['species returns source',`let calls=0,caught;const b=new ArrayBuffer(4);b.constructor={[Symbol.species]:function(){calls++;return b}};try{b.slice()}catch(e){caught=e.name}return [calls,caught];`,[1,'TypeError']],
  ['species detaches source',`let calls=0,caught;const b=new ArrayBuffer(4);b.constructor={[Symbol.species]:function(n){calls++;b.transfer();return new ArrayBuffer(n)}};try{b.slice()}catch(e){caught=e.name}return [calls,caught];`,[1,'TypeError']],
  ['species storage tail remains untouched',`let calls=0;const source=new Uint8Array([7,8]);const target=new Uint8Array([1,2,3,4]);source.buffer.constructor={[Symbol.species]:function(){calls++;return target.buffer}};const c=source.buffer.slice();return [calls,c===target.buffer,...target];`,[1,true,7,8,3,4]]
  ,['derived species constructor',`class B extends ArrayBuffer{}const b=new B(4);new Uint8Array(b)[1]=9;const c=b.slice(1,3);return [c instanceof B,c.byteLength,new Uint8Array(c)[0]];`,[true,2,9]]
] as const)('retains ArrayBuffer slice %s across one-step checkpoints',async(_name,source,returnValue)=>{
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
