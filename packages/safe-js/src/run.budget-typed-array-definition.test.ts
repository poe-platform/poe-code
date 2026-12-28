import {expect,it} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each([
 ['number',`let calls=0;const a=new Uint8Array(1);Object.defineProperty(a,'0',{value:{valueOf(){calls++;return 7}}});return [calls,a[0]===7];`,1],
 ['BigInt',`let calls=0;const a=new BigInt64Array(1);Object.defineProperty(a,'0',{value:{valueOf(){calls++;return '12345'}}});return [calls,a[0]===12345n];`,1]
] as const)('retains typed-array %s definition conversion across checkpoints',async(_name,source,maxSteps)=>{
 expect(await run(source)).toMatchObject({ok:true,returnValue:[1,true]});
 let snapshot:RunSnapshot|undefined,result;
 for(let slice=0;slice<60;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps})});
  try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject({ok:true,returnValue:[1,true]});
});

it.each([
 ['Reflect definition',`let calls=0;const a=new Uint8Array(1);const ok=Reflect.defineProperty(a,'0',{value:{valueOf(){calls++;return 7}}});return [ok,calls,a[0]];`,[true,1,7]],
 ['Proxy forwarding',`let log='';const a=new BigInt64Array(1);const p=new Proxy(a,{defineProperty(t,k,d){log+='d';return Reflect.defineProperty(t,k,d)}});Object.defineProperty(p,'0',{value:{valueOf(){log+='v';return '12345'}}});return [log,a[0]===12345n];`,['dv',true]],
 ['detachment during conversion',`let calls=0;const a=new Uint8Array(1);const ok=Reflect.defineProperty(a,'0',{value:{valueOf(){calls++;a.buffer.transfer();return 7}}});return [ok,calls,a.length];`,[true,1,0]],
 ['invalid attributes before conversion',`let calls=0;const a=new Uint8Array(1);const ok=Reflect.defineProperty(a,'0',{configurable:false,value:{valueOf(){calls++;return 7}}});return [ok,calls,a[0]];`,[false,0,0]],
 ['invalid BigInt string',`let calls=0,caught;const a=new BigInt64Array(1);try{Object.defineProperty(a,'0',{value:{valueOf(){calls++;return 'invalid'}}})}catch(e){caught=e.name}return [calls,caught];`,[1,'SyntaxError']],
 ['BigInt boolean cost',`let calls=0;const a=new BigUint64Array(1);Object.defineProperty(a,'0',{value:{valueOf(){calls++;return true}}});return [calls,a[0]===1n];`,[1,true],8],
 ['Float16 conversion',`let calls=0;const a=new Float16Array(1);Object.defineProperty(a,'0',{value:{valueOf(){calls++;return 1.5}}});return [calls,a[0]];`,[1,1.5]],
 ['ordinary array length conversions',`let calls=0;const a=[1,2];Object.defineProperty(a,'length',{value:{valueOf(){calls++;return 1}}});return [calls,a.length];`,[2,1]]
] as const)('preserves %s during definition checkpoints',async(_name,source,returnValue,maxSteps=1)=>{
 expect(await run(source)).toMatchObject({ok:true,returnValue});
 let snapshot:RunSnapshot|undefined,result;
 for(let slice=0;slice<180;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps})});
  try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject({ok:true,returnValue});
});
