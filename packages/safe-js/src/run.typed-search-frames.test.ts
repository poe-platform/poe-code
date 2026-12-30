import {expect,it,vi} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each(['at','includes','indexOf','lastIndexOf'])('restores TypedArray.%s index conversion without repeating it',async method=>{
  const source=`const values=new Uint8Array([1,2,3]);let calls=0;const index={valueOf(){calls++;mark();return -2;}};return [values.${method}(${method==='at'?'index':'2,index'}),calls];`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));
    const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:[method==='at'?2:method==='includes'?true:1,1]});expect(mark).not.toHaveBeenCalled();
  }finally{original.resume();await original;}
});

it.each(['includes','indexOf','lastIndexOf'])('advances TypedArray.%s through fresh budgets',async method=>{
  const source=`return new Uint8Array([1,2,3,4,5,6]).${method}(99);`;let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<25;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:3})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:method==='includes'?false:-1});
});

it.each(['at','includes','indexOf','lastIndexOf'].flatMap(method=>['detach','shrink'].map(change=>({method,change}))))('retains TypedArray.$method length after $change during conversion',async({method,change})=>{
  const source=`const buffer=new ArrayBuffer(3,{maxByteLength:6});const values=new Uint8Array(buffer);values.set([1,2,3]);const index={valueOf(){${change==='detach'?'buffer.transfer();':'buffer.resize(1);'}mark();return ${method==='lastIndexOf'?-1:1};}};return values.${method}(${method==='at'?'index':'undefined,index'});`;
  const expected=method==='at'?undefined:method==='includes'?true:-1;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));
    for(let cycle=0;cycle<2;cycle++){
      const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:expected});expect(mark).not.toHaveBeenCalled();
    }
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
});

it.each(['at','includes','indexOf','lastIndexOf'])('preserves TypedArray.%s empty-array conversion order',async method=>{
  const mark=vi.fn();const source=`return new Uint8Array(0).${method}(${method==='at'?'':'0,'}{valueOf(){mark();return 0;}});`;
  expect(await run(source,{bindings:{mark}})).toMatchObject({ok:true,returnValue:method==='at'?undefined:method==='includes'?false:-1});
  expect(mark).toHaveBeenCalledTimes(method==='at'?1:0);
});

it('preserves typed-array search comparison and index rules',async()=>{
  expect(await run(`const a=new Float64Array([NaN,-0,2]);const b=new BigInt64Array([1n,2n]);return [a.includes(NaN),a.indexOf(NaN),a.lastIndexOf(NaN),a.indexOf(0),a.lastIndexOf(0),a.at(-1),a.at(Infinity),a.includes(2,Infinity),a.indexOf(2,-Infinity),a.lastIndexOf(2,-Infinity),a.lastIndexOf(2,Infinity),b.includes(2n),b.includes(2),b.indexOf(2n)];`))
    .toMatchObject({ok:true,returnValue:[true,-1,-1,1,1,2,undefined,false,2,-1,2,true,false,1]});
});
