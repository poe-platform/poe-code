import {expect,it,vi} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each(['target','start','end'])('restores typed-array copyWithin %s conversion without repeating effects',async phase=>{
  const args=phase==='target'?'hook,0,3':phase==='start'?'1,hook,3':'1,0,hook';
  const source=`const a=new Uint8Array([1,2,3,4]);let calls=0;const hook={valueOf(){calls++;mark();return ${phase==='target'?1:phase==='start'?0:3};}};return [a.copyWithin(${args}),calls];`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));const mark=vi.fn();
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:[new Uint8Array([1,1,2,3]),1]});expect(mark).not.toHaveBeenCalled();
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:[new Uint8Array([1,1,2,3]),1]});}
});

it.each(['forward','backward'])('advances typed-array overlapping %s copying across fresh budgets',async direction=>{
  const source=`return new Uint8Array([1,2,3,4]).copyWithin(${direction==='forward'?'0,1,4':'1,0,3'});`;
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<80;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:new Uint8Array(direction==='forward'?[2,3,4,4]:[1,1,2,3])});
});

it.each(['Float16Array','Float64Array','BigInt64Array'])('retains %s raw bytes and view offsets through overlapping copy checkpoints',async name=>{
  const size=name==='Float16Array'?2:8;
  const input=Uint8Array.from({length:size*5},(_,i)=>i+1);
  const source=`const a=new ${name}(bytes.buffer,${size},3);a.copyWithin(1,0,2);return bytes;`;
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<80;slice++){
    const task=run(source,{snapshot,bindings:{bytes:input},budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot?.execution).toBeDefined();
  }
  const chunks=[0,1,1,2,4];
  const expected=Uint8Array.from({length:size*5},(_,i)=>chunks[Math.floor(i/size)]!*size+i%size+1);
  expect(result).toMatchObject({ok:true,returnValue:expected});
});

it.each(['grow','shrink','detach','detach-empty'])('retains copyWithin bounds after %s during the final conversion',async change=>{
  const mutation=change==='grow'?'buffer.resize(8)':change==='shrink'?'buffer.resize(2)':'buffer.transfer()';
  const source=`const buffer=new ArrayBuffer(4,{maxByteLength:8});const a=new Uint8Array(buffer);a.set([1,2,3,4]);const end={valueOf(){${mutation};mark();return 4;}};try{const result=a.copyWithin(${change==='detach-empty'?4:1},0,end);return ${change==='detach-empty'?'[result===a,a.length]':'result'};}catch(e){return e.name;}`;
  const expected=change==='detach'?'TypeError':change==='detach-empty'?[true,0]:new Uint8Array(change==='grow'?[1,1,2,3,0,0,0,0]:[1,1]);
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));const mark=vi.fn();
    expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:expected});expect(mark).not.toHaveBeenCalled();
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
});

it('preserves abrupt copyWithin coercion and finally through a checkpoint',async()=>{
  const source="const sentinel={};const log=[];const end={valueOf(){mark();throw sentinel;}};try{new Uint8Array([1,2]).copyWithin(1,0,end);}catch(e){log.push(e===sentinel);}finally{log.push('finally');}return log;";
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:[true,'finally']});expect(mark).not.toHaveBeenCalled();}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:[true,'finally']});}
});

it.each(['target','start'].flatMap(phase=>['-0','-0.5'].map(index=>({phase,index}))))('preserves copyWithin $phase $index across a later conversion checkpoint',async({phase,index})=>{
  const source=`const hook={valueOf(){mark();return ${phase==='target'?1:3};}};return new Uint8Array([1,2,3,4]).copyWithin(${phase==='target'?index+',hook,3':'1,'+index+',hook'});`;
  const expected=new Uint8Array(phase==='target'?[2,3,3,4]:[1,1,2,3]);
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:expected});expect(mark).not.toHaveBeenCalled();}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
});
