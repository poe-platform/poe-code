import {expect,it,vi} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each(['with-index','with-value','fill-value','fill-start','fill-end'])('restores typed-array %s coercion without repeating effects',async hook=>{
  const value=hook.endsWith('value')?9:hook.endsWith('end')?2:1;
  const expression=hook==='with-index'?'a.with(hook,9)':hook==='with-value'?'a.with(1,hook)':hook==='fill-value'?'a.fill(hook,1,2)':hook==='fill-start'?'a.fill(9,hook,2)':'a.fill(9,1,hook)';
  const source=`const a=new Uint8Array([1,2,3]);let calls=0;const hook={valueOf(){calls++;mark();return ${value};}};return [${expression},calls];`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));const mark=vi.fn();
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:[new Uint8Array([1,9,3]),1]});expect(mark).not.toHaveBeenCalled();
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:[new Uint8Array([1,9,3]),1]});}
});

it.each(['fill','with'])('advances TypedArray.%s across fresh budgets',async method=>{
  const source=`return new Uint8Array([1,2,3]).${method}(${method==='fill'?'9':'1,9'});`;
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<80;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:new Uint8Array(method==='fill'?[9,9,9]:[1,9,3])});
});

it.each(['fill','with'].flatMap(method=>['grow','shrink','detach'].map(change=>({method,change}))))('preserves $method length and bounds after $change during value conversion',async({method,change})=>{
  const mutation=change==='grow'?'buffer.resize(6)':change==='shrink'?'buffer.resize(2)':'buffer.transfer()';
  const source=`const buffer=new ArrayBuffer(3,{maxByteLength:6});const a=new Uint8Array(buffer);a.set([1,2,3]);const value={valueOf(){${mutation};mark();return 9;}};try{return a.${method}(${method==='fill'?'value,1':'1,value'});}catch(e){return e.name;}`;
  const expected=change==='detach'?(method==='fill'?'TypeError':'RangeError'):new Uint8Array(method==='with'?(change==='grow'?[1,9,3]:[1,9,0]):(change==='grow'?[1,9,9,0,0,0]:[1,9]));
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));const mark=vi.fn();
    expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:expected});expect(mark).not.toHaveBeenCalled();
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
});

it.each(['fill','with'].flatMap(method=>["'11'","true"].map(value=>({method,value}))))('advances BigInt $method conversion of $value across bounded budgets',async({method,value})=>{
  const source=`return new BigInt64Array([1n,2n,3n]).${method}(${method==='fill'?value:'1,'+value});`;
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<80;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:value==='true'?16:1})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot?.execution).toBeDefined();
  }
  const replacement=value==='true'?1n:11n;
  expect(result).toMatchObject({ok:true,returnValue:new BigInt64Array(method==='fill'?[replacement,replacement,replacement]:[1n,replacement,3n])});
});

it.each(['fill','with'])('preserves abrupt %s value conversion and finally across a checkpoint',async method=>{
  const source=`const sentinel={};const log=[];const value={valueOf(){mark();throw sentinel;}};try{new Uint8Array([1,2]).${method}(${method==='fill'?'value':'0,value'});}catch(e){log.push(e===sentinel);}finally{log.push('finally');}return log;`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:[true,'finally']});expect(mark).not.toHaveBeenCalled();}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:[true,'finally']});}
});

it.each(['-0','-0.5'])('preserves replacement index %s across a value-conversion checkpoint',async index=>{
  const source=`const value={valueOf(){mark();return 9;}};return new Uint8Array([1,2]).with(${index},value);`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:new Uint8Array([9,2])});expect(mark).not.toHaveBeenCalled();}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:new Uint8Array([9,2])});}
});

it.each(['-0','-0.5'])('preserves fill start %s across an end-conversion checkpoint',async start=>{
  const source=`const end={valueOf(){mark();return 2;}};return new Uint8Array([1,2]).fill(9,${start},end);`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:new Uint8Array([9,9])});expect(mark).not.toHaveBeenCalled();}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:new Uint8Array([9,9])});}
});
