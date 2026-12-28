import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each(['Map','WeakMap'])('retains %s.getOrInsertComputed callback progress',async kind=>{
 const source=`const key={},m=new ${kind}();let calls=0;await 0;const value=m.getOrInsertComputed(key,k=>{calls++;m.set(k,'temporary');calls++;return 'final'});return [value,m.get(key),calls]`,initial=run(source),expected={ok:true,returnValue:['final','final',2]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each(['Map','WeakMap'])('preserves %s computed insertion semantics across restores',async kind=>{
 const source=`const a={},b={},m=new ${kind}(),log=[];await 0;
 const first=m.getOrInsertComputed(a,k=>{log.push(k===a);m.set(b,8);m.set(k,1);m.delete(k);return {value:7}});
 const same=m.getOrInsertComputed(a,()=>{throw 'unexpected'});
 let invalid;try{m.getOrInsertComputed(a,null)}catch(e){invalid=e.name}
 const missing=m.getOrInsertComputed({},()=>undefined);
 return [first===same,first===m.get(a),first.value,m.get(b),missing,log,invalid]`,expected={ok:true,returnValue:[true,true,7,8,undefined,[true],'TypeError']},initial=run(source);
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<180;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:4})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each(['Map','WeakMap'])('preserves %s nested callbacks and abrupt identity',async kind=>{
 const source=`const a={},b={},m=new ${kind}(),marker={},log=[];await 0;
 let caught=false;try{m.getOrInsertComputed(a,k=>{log.push('a');m.set(k,1);m.getOrInsertComputed(b,()=>{log.push('b');return 2});throw marker})}catch(e){caught=e===marker}
 return [caught,m.get(a),m.get(b),log]`,expected={ok:true,returnValue:[true,1,2,['a','b']]},initial=run(source);
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<140;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:3})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each(['Map','WeakMap'])('preserves %s indirect insertion callback this and argument',async kind=>{
 const source=`const key={},m=new ${kind}();let seen;await 0;const value=Reflect.apply(${kind}.prototype.getOrInsertComputed,m,[key,function(k){'use strict';seen=[this===undefined,k===key,arguments.length];return 3}]);return [value,seen]`,expected={ok:true,returnValue:[3,[true,true,1]]},initial=run(source);
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:3})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each(['Map','WeakMap'])('independently restores %s during its insertion callback',async kind=>{
 const source=`const key={},m=new ${kind}();let calls=0;await 0;const result=m.getOrInsertComputed(key,k=>{calls++;m.set(k,'temporary');calls++;return 'final'});return [result,m.get(key),calls]`,expected={ok:true,returnValue:['final','final',2]},initial=run(source);
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot.heap as Record<string,any>;
  const frame=Object.values(heap).find(f=>f.kind==='reflection-frame'&&f.operation===`${kind}.getOrInsertComputed`&&f.call!==undefined);
  if(frame===undefined||!Object.values(heap).some(n=>(n.kind==='map'||n.kind==='guest-weakcollection')&&n.entries.some((entry:unknown[])=>entry[1]==='temporary')))continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  return;
 }
 throw new Error(`No ${kind} callback checkpoint`);
});

it.each(['Map','WeakMap'])('stores %s async callback promise without awaiting it',async kind=>{
 const source=`const key={},m=new ${kind}();let calls=0;await 0;const value=m.getOrInsertComputed(key,async()=>{calls++;await 0;calls++;return 'done'});const same=value===m.get(key);return [same,await value,calls]`,expected={ok:true,returnValue:[true,'done',2]},initial=run(source);
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<140;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:3})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it('rejects a callback phase without a child call at a WeakMap store checkpoint',async()=>{
 const source=`const key={},other={},other2={},m=new WeakMap([[other,1],[other2,2]]);let calls=0;await 0;return m.getOrInsertComputed(key,()=>{calls++;return {calls}})`,initial=run(source);
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject({ok:true,returnValue:{calls:1}});
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1,arrayLength:2})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot.heap as Record<string,any>;
  const frame=Object.values(heap).find(f=>f.kind==='reflection-frame'&&f.operation==='WeakMap.getOrInsertComputed'&&heap[f.state.id].entries.phase==='store');
  if(frame===undefined)continue;
  expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:{calls:1}});
  const changed=structuredClone(snapshot);(changed.heap as Record<string,any>)[frame.state.id].entries.phase='call';
  await expect(run(source,{snapshot:changed})).rejects.toMatchObject({name:'SnapshotValidationError'});
  return;
 }
 throw new Error('No WeakMap store checkpoint');
});
