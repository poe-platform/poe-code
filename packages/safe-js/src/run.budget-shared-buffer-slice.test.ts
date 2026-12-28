import {expect,it} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each([
  ['byte copy',`const b=new SharedArrayBuffer(4);const a=new Uint8Array(b);a[1]=7;a[2]=8;const c=b.slice(1,3);const v=new Uint8Array(c);return [v.length,v[0],v[1]];`,[2,7,8]],
  ['start and end conversion',`let log='';const b=new SharedArrayBuffer(4);const c=b.slice({valueOf(){log+='s';return 1}},{valueOf(){log+='e';return 3}});return [log,c.byteLength];`,['se',2]],
  ['species lookup and construction',`let log='';const b=new SharedArrayBuffer(4);b.constructor={get [Symbol.species](){log+='g';return function(n){log+='c';return new SharedArrayBuffer(n)}}};const c=b.slice(1,3);return [log,c.byteLength];`,['gc',2]]
  ,['growth retains captured length',`const b=new SharedArrayBuffer(2,{maxByteLength:8});let log='';const c=b.slice({valueOf(){log+='s';b.grow(6);return 0}},{valueOf(){log+='e';return 8}});return [log,b.byteLength,c.byteLength,c.growable];`,['se',6,2,false]],
  ['negative zero',`const b=new SharedArrayBuffer(2);new Uint8Array(b)[0]=7;let calls=0;const c=b.slice({valueOf(){calls++;return -0.5}},1);return [calls,new Uint8Array(c)[0]];`,[1,7]],
  ['source species rejection',`const b=new SharedArrayBuffer(2);let calls=0,caught;b.constructor={[Symbol.species]:function(){calls++;return b}};try{b.slice()}catch(e){caught=e.name}return [calls,caught];`,[1,'TypeError']],
  ['short species rejection',`const b=new SharedArrayBuffer(2);let calls=0,caught;b.constructor={[Symbol.species]:function(){calls++;return new SharedArrayBuffer(1)}};try{b.slice()}catch(e){caught=e.name}return [calls,caught];`,[1,'TypeError']],
  ['abrupt end',`const b=new SharedArrayBuffer(2);let calls=0,caught;try{b.slice(0,{valueOf(){calls++;throw 7}})}catch(e){caught=e}return [calls,caught];`,[1,7]],
  ['abrupt species',`const b=new SharedArrayBuffer(2);let calls=0,caught;b.constructor={get [Symbol.species](){calls++;throw 7}};try{b.slice()}catch(e){caught=e}return [calls,caught];`,[1,7]],
  ['species tail and identity',`let calls=0;const b=new SharedArrayBuffer(2);const a=new Uint8Array(b);a[0]=7;a[1]=8;const c=new SharedArrayBuffer(4);const v=new Uint8Array(c);v[2]=3;v[3]=4;b.constructor={[Symbol.species]:function(){calls++;return c}};const d=b.slice();return [calls,d===c,...v];`,[1,true,7,8,3,4]],
  ['empty slice',`const b=new SharedArrayBuffer(2);let log='';const c=b.slice({valueOf(){log+='s';return Infinity}},{valueOf(){log+='e';return -Infinity}});return [log,c.byteLength];`,['se',0]]
] as const)('retains SharedArrayBuffer slice %s across one-step checkpoints',async(_name,source,returnValue)=>{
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
