import {expect,it,vi} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([
  {method:'map',hook:'callback',expected:[2,4,6]},
  {method:'filter',hook:'callback',expected:[1,3]},
  ...['map','filter','slice','subarray'].map(method=>({method,hook:'species',expected:method==='map'?[2,4,6]:method==='filter'?[1,3]:[2,3]})),
  ...['map','filter','slice','subarray'].map(method=>({method,hook:'construct',expected:method==='map'?[2,4,6]:method==='filter'?[1,3]:[2,3]})),
  {method:'map',hook:'convert',expected:[2,4,6]},
  {method:'slice',hook:'start',expected:[2,3]},
  {method:'subarray',hook:'start',expected:[2,3]}
])('restores TypedArray.$method during $hook without repeating work',async({method,hook,expected})=>{
  const source=`const a=new Uint8Array([1,2,3]);let calls=0;
    class Result extends Uint8Array {constructor(...args){super(...args);${hook==='construct'?'calls++;mark();':''}}}
    Object.defineProperty(a,'constructor',{value:{get [Symbol.species](){${hook==='species'?'calls++;mark();':''}return Result;}}});
    const result=a.${method}(${method==='map'||method==='filter'?`(value,index)=>{${hook==='callback'?'if(index===0){calls++;mark();}':''}return ${method==='filter'?'value!==2':hook==='convert'?'{valueOf(){if(index===0){calls++;mark();}return value*2;}}':'value*2'};}`:hook==='start'?'{valueOf(){calls++;mark();return 1;}}':'1'});
    return [[...result],result instanceof Result,calls];`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));
    for(let cycle=0;cycle<2;cycle++){
      const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:[expected,true,1]});expect(mark).not.toHaveBeenCalled();
    }
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:[expected,true,1]});}
});

it.each(['"12345"','true','({valueOf(){effect();return "12345";}})'])('resumes map BigInt conversion of %s with fresh conversion budgets',async value=>{
  const source=`return String(new BigInt64Array([1n]).map(()=>${value})[0]);`;
  const effect=vi.fn();let snapshot:RunSnapshot|undefined;let result;
  for(let slice=0;slice<70;slice++){
    const execution=run(source,{snapshot,bindings:{effect},budget:new Budget({maxSteps:value==='true'?32:2})});
    try{result=await execution;break;}
    catch(error){expect(error).toMatchObject({code:'budgetExceeded',budget:'steps'});}
    snapshot=JSON.parse(await dump(execution,{onFailure:'checkpoint'}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:value==='true'?'1':'12345'});
  expect(effect).toHaveBeenCalledTimes(value.startsWith('(')?1:0);
});

it.each(['map','filter','slice','subarray'])('advances TypedArray.%s through small budgets',async method=>{
  const source=`const a=new Uint8Array([1,2,3]);class Result extends Uint8Array {constructor(...args){super(...args);effect();}}a.constructor={[Symbol.species]:Result};return [...a.${method}(${method==='map'?'value=>value*2':method==='filter'?'value=>value!==2':'1'})];`;
  const effect=vi.fn();let snapshot:RunSnapshot|undefined;let result;
  for(let slice=0;slice<160;slice++){
    const execution=run(source,{snapshot,bindings:{effect},budget:new Budget({maxSteps:2})});
    try{result=await execution;break;}
    catch(error){expect(error).toMatchObject({code:'budgetExceeded',budget:'steps'});}
    snapshot=JSON.parse(await dump(execution,{onFailure:'checkpoint'}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:method==='map'?[2,4,6]:method==='filter'?[1,3]:[2,3]});expect(effect).toHaveBeenCalledTimes(1);
});

it.each(['map','filter'])('preserves %s elements and length after callback detachment',async method=>{
  const source=`const a=new Float64Array([1,2,3]);const seen=[];const result=a.${method}((value,index)=>{seen.push(value);if(index===0){a.buffer.transfer();mark();}return ${method==='map'?'value??9':'true'};});return [[...result],seen];`;
  const expected=[method==='map'?[1,9,9]:[1,NaN,NaN],[1,undefined,undefined]];
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));
    const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:expected});expect(mark).not.toHaveBeenCalled();
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
});

it.each(['map','filter','slice','subarray'])('preserves %s species result aliasing and constructor getter progress',async method=>{
  const source=`const a=new Uint8Array([1,2,3]);const target=new Uint8Array(3);let calls=0;
    Object.defineProperty(a,'constructor',{get(){calls++;mark();return {[Symbol.species]:function(){return target;}};}});
    const result=a.${method}(${method==='map'?'value=>value*2':method==='filter'?'value=>value!==2':'1'});return [result===target,[...target],calls];`;
  const expected=[true,method==='map'?[2,4,6]:method==='filter'?[1,3,0]:method==='slice'?[2,3,0]:[0,0,0],1];
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));
    const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:expected});expect(mark).not.toHaveBeenCalled();
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
});

it.each(['slice','subarray'])('retains %s start and end conversions across two checkpoints',async method=>{
  const source=`const a=new Uint8Array([1,2,3,4]);let calls=0;const result=a.${method}({valueOf(){calls++;mark();return 1;}},{valueOf(){calls++;mark();return 3;}});return [[...result],calls,result.buffer===a.buffer];`;
  const expected=[[2,3],2,method==='subarray'];const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{
    await entered.promise;await original.pause();const first=JSON.parse(await dump(original));
    const nextEntered=Promise.withResolvers<void>();const next=run(source,{snapshot:first,bindings:{mark:()=>nextEntered.resolve()}});
    try{
      await nextEntered.promise;await next.pause();const second=JSON.parse(await dump(next));const mark=vi.fn();
      expect(await run(source,{snapshot:second,bindings:{mark}})).toMatchObject({ok:true,returnValue:expected});expect(mark).not.toHaveBeenCalled();
    }finally{next.resume();expect(await next).toMatchObject({ok:true,returnValue:expected});}
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
});
