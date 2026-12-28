import {expect,it} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each([
  ["resizable buffer", `let calls=0;const b=new ArrayBuffer(2,{maxByteLength:8});b.resize({valueOf(){calls++;return 4}});return [calls,b.byteLength];`, [1,4]],
  ["growable shared buffer", `let calls=0;const b=new SharedArrayBuffer(2,{maxByteLength:8});b.grow({valueOf(){calls++;return 4}});return [calls,b.byteLength];`, [1,4]],
  ["abrupt resize coercion", `let calls=0,caught;const b=new ArrayBuffer(2,{maxByteLength:8});try{b.resize({valueOf(){calls++;throw 7}})}catch(e){caught=e}return [calls,caught,b.byteLength];`, [1,7,2]],
  ["detachment during resize coercion", `let log='',caught;const b=new ArrayBuffer(2,{maxByteLength:8});try{b.resize({valueOf(){log+='before';b.transfer();log+='after';return 4}})}catch(e){caught=e.name}return [log,caught,b.detached];`, ['beforeafter','TypeError',true]],
  ["already detached resize", `let calls=0,caught;const b=new ArrayBuffer(2,{maxByteLength:8});b.transfer();try{b.resize({valueOf(){calls++;return 4}})}catch(e){caught=e.name}return [calls,caught];`, [1,'TypeError']],
  ["nested resize", `let log='';const b=new ArrayBuffer(2,{maxByteLength:8});b.resize({valueOf(){log+='before';b.resize(3);log+='after';return 4}});return [log,b.byteLength];`, ['beforeafter',4]],
  ["nested growth rejects shrinking", `let log='',caught;const b=new SharedArrayBuffer(2,{maxByteLength:8});try{b.grow({valueOf(){log+='before';b.grow(6);log+='after';return 4}})}catch(e){caught=e.name}return [log,caught,b.byteLength];`, ['beforeafter','RangeError',6]],
  ["coercion fallback", `let log='';const b=new ArrayBuffer(2,{maxByteLength:8});b.resize({valueOf(){log+='v';return {}},toString(){log+='s';return '4'}});return [log,b.byteLength];`, ['vs',4]],
  ["symbol primitive hook", `let log='';const b=new SharedArrayBuffer(2,{maxByteLength:8});b.grow({get [Symbol.toPrimitive](){log+='g';return function(hint){log+=hint;return 4}}});return [log,b.byteLength];`, ['gnumber',4]],
  ["negative fractional resize", `let calls=0;const b=new ArrayBuffer(2,{maxByteLength:8});b.resize({valueOf(){calls++;return -0.5}});return [calls,b.byteLength];`, [1,0]],
  ["invalid length before detach check", `let calls=0,caught;const b=new ArrayBuffer(2,{maxByteLength:8});try{b.resize({valueOf(){calls++;b.transfer();return -1}})}catch(e){caught=e.name}return [calls,caught,b.detached];`, [1,'RangeError',true]]
] as const)("retains %s across one-step checkpoints",async(_name,source,returnValue)=>{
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
