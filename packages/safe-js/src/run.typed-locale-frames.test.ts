import {expect,it,vi} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each(['get','call','convert'])('restores TypedArray.toLocaleString element %s without repeating effects',async hook=>{
  const source=`let calls=0;Object.defineProperty(Number.prototype,'toLocaleString',{get(){${hook==='get'?'if(++calls===1)mark();':''}return function(){${hook==='call'?'if(++calls===1)mark();':''}const value=Number(this);return ${hook==='convert'?'{toString(){if(++calls===1)mark();return String(value);}}':'String(value)'};}}});return [new Uint8Array([3,2,1]).toLocaleString(),calls];`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));
    const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:['3,2,1',3]});expect(mark).not.toHaveBeenCalled();
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:['3,2,1',3]});}
});

it('advances typed-array locale formatting across fresh budgets',async()=>{
  const source="Number.prototype.toLocaleString=function(){effect(Number(this));return String(this);};return new Uint8Array([3,2,1]).toLocaleString();";
  const effect=vi.fn();let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<30;slice++){
    const task=run(source,{snapshot,bindings:{effect},budget:new Budget({maxSteps:8})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:'3,2,1'});expect(effect.mock.calls.flat()).toEqual([3,2,1]);
});

it.each(['Uint8Array','BigInt64Array'])('preserves %s locale arguments and receiver through repeated checkpoints',async name=>{
  const bigint=name==='BigInt64Array';
  const source=`const options={};const calls=[];${bigint?'BigInt':'Number'}.prototype.toLocaleString=function(locales,opts){'use strict';calls.push([typeof this,String(this),locales,opts===options]);mark();return {toString(){return String(calls.length);}};};return [new ${name}([${bigint?'3n,2n,1n':'3,2,1'}]).toLocaleString('en-US',options),calls];`;
  const tasks:ReturnType<typeof run>[]=[];let snapshot:RunSnapshot|undefined;
  try{
    for(let index=0;index<3;index++){
      const entered=Promise.withResolvers<void>();const task=run(source,{snapshot,bindings:{mark:()=>entered.resolve()}});tasks.push(task);
      await entered.promise;await task.pause();snapshot=JSON.parse(await dump(task));
    }
    const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:['1,2,3',[[''+(bigint?'bigint':'number'),'3','en-US',true],[''+(bigint?'bigint':'number'),'2','en-US',true],[''+(bigint?'bigint':'number'),'1','en-US',true]]]});expect(mark).not.toHaveBeenCalled();
  }finally{for(const task of tasks){task.resume();await task;}}
});

it.each(['detach','shrink','grow'])('preserves original locale length after %s in the element method',async mutation=>{
  const change=mutation==='detach'?'buffer.transfer();':mutation==='shrink'?'buffer.resize(1);':'buffer.resize(6);';
  const source=`const buffer=new ArrayBuffer(3,{maxByteLength:6});const a=new Uint8Array(buffer);a.set([3,2,1]);let calls=0;Number.prototype.toLocaleString=function(){if(++calls===1){${change}mark();}return String(this);};return [a.toLocaleString(),calls];`;
  const expected=mutation==='grow'?['3,2,1',3]:['3,,',1];
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));
    const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:expected});expect(mark).not.toHaveBeenCalled();
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
});

it.each(['get','call','convert'])('preserves an abrupt %s completion through a locale checkpoint',async hook=>{
  const source=`const sentinel={};const log=[];Object.defineProperty(Number.prototype,'toLocaleString',{get(){${hook==='get'?'mark();throw sentinel;':''}return function(){${hook==='call'?'mark();throw sentinel;':''}return {toString(){mark();throw sentinel;}};};}});try{new Uint8Array([1,2]).toLocaleString();}catch(e){log.push(e===sentinel);}finally{log.push('finally');}return log;`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:[true,'finally']});expect(mark).not.toHaveBeenCalled();}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:[true,'finally']});}
});

it('advances every locale formatting phase with one-step budgets',async()=>{
  const source="Number.prototype.toLocaleString=function(){effect();return {toString(){return 'v';}};};return new Uint8Array([1]).toLocaleString();";
  const effect=vi.fn();let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<150;slice++){
    const task=run(source,{snapshot,bindings:{effect},budget:new Budget({maxSteps:1})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:'v'});expect(effect).toHaveBeenCalledTimes(1);
});

it('retains completed element coercion when its string exceeds the current budget',async()=>{
  const source="Number.prototype.toLocaleString=function(){return {toString(){effect();return 10n**100n;}};};return new Uint8Array([1]).toLocaleString();";
  const effect=vi.fn();const original=run(source,{bindings:{effect},budget:new Budget({stringLength:64})});
  await expect(original).rejects.toMatchObject({budget:'stringLength'});
  expect(effect).toHaveBeenCalledTimes(1);
  const snapshot=JSON.parse(await dump(original,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot,bindings:{effect}})).toMatchObject({ok:true,returnValue:'1'+'0'.repeat(100)});
  expect(effect).toHaveBeenCalledTimes(1);
});

it('retains completed locale elements when concatenation exceeds the current budget',async()=>{
  const source="Number.prototype.toLocaleString=function(){effect();return '0123456789'.repeat(3);};return new Uint8Array([1,2,3]).toLocaleString();";
  const effect=vi.fn();const original=run(source,{bindings:{effect},budget:new Budget({stringLength:64})});
  await expect(original).rejects.toMatchObject({budget:'stringLength'});expect(effect).toHaveBeenCalledTimes(3);
  const snapshot=JSON.parse(await dump(original,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{effect}})).toMatchObject({ok:true,returnValue:Array(3).fill('0123456789'.repeat(3)).join(',')});
  expect(effect).toHaveBeenCalledTimes(3);
});
