import {expect,it,vi} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([
  {name:'reduce',expected:6,seen:[1,2,3]}, {name:'reduceRight',expected:6,seen:[3,2,1]},
  {name:'forEach',expected:undefined,seen:[1,2,3]}, {name:'every',expected:false,seen:[1]},
  {name:'some',expected:true,seen:[1,2]}, {name:'find',expected:2,seen:[1,2]},
  {name:'findIndex',expected:1,seen:[1,2]}, {name:'findLast',expected:2,seen:[3,2]},
  {name:'findLastIndex',expected:1,seen:[3,2]}
])("restores TypedArray.$name callbacks without repeating completed work",async({name,expected,seen})=>{
  const reduce=name.startsWith('reduce');
  const source=`const seen=[];const result=new Uint8Array([1,2,3]).${name}((...args)=>{const value=args[${reduce?1:0}];seen.push(value);mark(value);return ${reduce?'args[0]+value':'value===2'};},${reduce?'0':'undefined'});return [result,seen];`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));
    for(let cycle=0;cycle<2;cycle++){
      const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:[expected,seen]});expect(mark.mock.calls.flat()).toEqual(seen.slice(1));
    }
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:[expected,seen]});}
});

it.each(['reduce','find'])("retains TypedArray.%s callback progress under small budgets",async name=>{
  const source=`let count=0;const result=new Uint8Array([1,2,3]).${name}((...args)=>{const value=args[${name==='reduce'?1:0}];effect(value);for(let i=0;i<4;i++)count++;return ${name==='reduce'?'args[0]+value':'value===3'};},0);return [result,count];`;
  const effect=vi.fn();let snapshot:RunSnapshot|undefined;let result;
  for(let slice=0;slice<40;slice++){
    const execution=run(source,{snapshot,bindings:{effect},budget:new Budget({maxSteps:30})});
    try{result=await execution;break;}
    catch(error){expect(error).toMatchObject({code:'budgetExceeded',budget:'steps'});}
    snapshot=JSON.parse(await dump(execution,{onFailure:'checkpoint'}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:[name==='reduce'?6:3,12]});expect(effect.mock.calls).toEqual([[1],[2],[3]]);
});

it.each(['detach','shrink'])("retains the initial typed array length after a callback's %s",async mutation=>{
  const source=`const buffer=new ArrayBuffer(3,{maxByteLength:4});const array=new Uint8Array(buffer);array.set([1,2,3]);const seen=[];
    const result=array.reduce((sum,value,index)=>{seen.push(value);if(index===0){${mutation==='detach'?'buffer.transfer();':'buffer.resize(1);'}mark();}return sum+(value??10);},0);return [result,seen,array.length];`;
  const expected=[21,[1,undefined,undefined],mutation==='detach'?0:1];
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));
    for(let cycle=0;cycle<2;cycle++){
      const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:expected});expect(mark).not.toHaveBeenCalled();
    }
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
});

it.each(['Uint8Array','Float16Array','Float64Array','BigInt64Array','BigUint64Array'])("preserves %s reduction contents and aliasing",async type=>{
  const big=type.startsWith('Big');
  const source=`const array=new ${type}([${big?'1n,2n,3n':'1,2,3'}]);const sum={value:${big?'0n':'0'}};
    const result=array.reduce((acc,value,index,receiver)=>{if(acc!==sum||receiver!==array)throw 'identity';acc.value+=value;if(index===0)mark();return acc;},sum);return [result===sum,String(sum.value)];`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));
    const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:[true,'6']});expect(mark).not.toHaveBeenCalled();
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:[true,'6']});}
});

it.each(['reduceRight','findLast'])("advances TypedArray.%s through one-step budgets",async name=>{
  const source=`return new Uint8Array([1,2]).${name}(${name==='reduceRight'?'(sum,value)=>sum+value':'value=>value===1'});`;
  let snapshot:RunSnapshot|undefined;let result;
  for(let slice=0;slice<100;slice++){
    const execution=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await execution;break;}
    catch(error){expect(error).toMatchObject({code:'budgetExceeded',budget:'steps'});}
    snapshot=JSON.parse(await dump(execution,{onFailure:'checkpoint'}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:name==='reduceRight'?3:1});
});

it("preserves a find result captured before its callback detaches the buffer",async()=>{
  const source=`const array=new Uint8Array([7,8]);return array.find(value=>{array.buffer.transfer();mark();return true;});`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));
    const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:7});expect(mark).not.toHaveBeenCalled();
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:7});}
});

it("preserves async predicate truthiness across restore",async()=>{
  const source=`return new Uint8Array([1,2]).some(async()=>{mark();return false;});`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));
    const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:true});expect(mark).not.toHaveBeenCalled();
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:true});}
});

it("restores nested typed callbacks and the identity of an abrupt result",async()=>{
  const source=`const failure={};let calls=0;try{new Uint8Array([1]).forEach(()=>new Uint8Array([2]).reduce(()=>{calls++;mark();throw failure;},0));}catch(error){return [error===failure,calls];}`;
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));
    const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:[true,1]});expect(mark).not.toHaveBeenCalled();
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:[true,1]});}
});
