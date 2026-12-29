import {expect,it,vi} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each(['offset','length-get','length-number','element-get','element-number'])('restores typed-array set %s without repeating effects',async phase=>{
  const hook='mark();calls++;';
  const offset=phase==='offset'?`{valueOf(){${hook}return 1;}}`:'1';
  const length=phase==='length-get'?`get length(){${hook}return 2;}`:phase==='length-number'?`length:{valueOf(){${hook}return 2;}}`:'length:2';
  const element=phase==='element-get'?`get 0(){${hook}return 7;}`:phase==='element-number'?`0:{valueOf(){${hook}return 7;}}`:'0:7';
  const source=`let calls=0;const a=new Uint8Array([1,2,3,4]);const input={${length},${element},1:8};const result=a.set(input,${offset});return [a,calls,result];`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));const mark=vi.fn();
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:[new Uint8Array([1,7,8,4]),1,undefined]});
    expect(mark).not.toHaveBeenCalled();
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:[new Uint8Array([1,7,8,4]),1,undefined]});}
});

it('advances typed-array set element copying across fresh budgets',async()=>{
  const source='const a=new Uint8Array(4);a.set([1,2,3,4]);return a;';
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<80;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:new Uint8Array([1,2,3,4])});
});

it.each([
  {name:'overlapping Number',bindings:{input:new Uint16Array([1,2,3,4])},source:'input.set(input.subarray(0,3),1);return input;',expected:new Uint16Array([1,1,2,3])},
  {name:'overlapping BigInt',bindings:{input:new BigInt64Array([1n,2n,3n,4n])},source:'input.set(input.subarray(0,3),1);return input;',expected:new BigInt64Array([1n,1n,2n,3n])},
  {name:'overlapping different element types',bindings:{input:new Uint16Array([1,2,3,4])},source:'const target=new Float16Array(input.buffer);target.set(input.subarray(0,3),1);return Array.from(target);',expected:[2**-24,1,2,3]},
  {name:'BigInt element conversion',steps:8,bindings:{input:['11',true],target:new BigInt64Array(2)},source:'target.set(input);return target;',expected:new BigInt64Array([11n,1n])},
])('retains $name set progress across bounded budgets',async({source,expected,steps=1,bindings})=>{
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<120;slice++){
    const task=run(source,{snapshot,bindings,budget:new Budget({maxSteps:steps})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});

it('preserves raw Float64 NaN payload bytes and overlapping view offsets across set checkpoints',async()=>{
  const bytes=new Uint8Array([1,0,0,0,0,0,248,127,2,0,0,0,0,0,248,127,3,0,0,0,0,0,248,127,4,0,0,0,0,0,248,127]);
  const source='const a=new Float64Array(bytes.buffer,8,3);a.set(a.subarray(0,2),1);return bytes;';
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,bindings:{bytes},budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:new Uint8Array([...bytes.slice(0,16),...bytes.slice(8,24)])});
});

it.each(['grow','shrink','detach'])('retains validated set bounds after %s in a source length getter',async change=>{
  const mutation=change==='grow'?'buffer.resize(8)':change==='shrink'?'buffer.resize(2)':'buffer.transfer()';
  const source=`const buffer=new ArrayBuffer(4,{maxByteLength:8});const a=new Uint8Array(buffer);const log=[];a.set({get length(){${mutation};mark();return 4;},get 0(){log.push(0);return 1;},get 1(){log.push(1);return 2;},get 2(){log.push(2);return 3;},get 3(){log.push(3);return 4;}});return [a.length,${change==='detach'?'[]':'Array.from(a)'},log];`;
  const expected=change==='grow'?[8,[1,2,3,4,0,0,0,0],[0,1,2,3]]:change==='shrink'?[2,[1,2],[0,1,2,3]]:[0,[],[0,1,2,3]];
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:expected});expect(mark).not.toHaveBeenCalled();}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
});

it.each(['-0','-0.5','Infinity'])('retains set offset %s across the source length getter',async offset=>{
  const source=`const a=new Uint8Array(2);try{a.set({get length(){mark();return 1;},0:9},${offset});return Array.from(a);}catch(e){return e.name;}`;
  const expected=offset==='Infinity'?'RangeError':[9,0];
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:expected});expect(mark).not.toHaveBeenCalled();}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
});

it('preserves abrupt set element conversion and finally across a checkpoint',async()=>{
  const source='const sentinel={};const a=new Uint8Array(2);const log=[];try{a.set([7,{valueOf(){mark();throw sentinel;}}]);}catch(e){log.push(e===sentinel);}finally{log.push(Array.from(a));}return log;';
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:[true,[7,0]]});expect(mark).not.toHaveBeenCalled();}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:[true,[7,0]]});}
});
