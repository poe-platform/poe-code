import {expect,it,vi} from 'vitest';
import {Budget,createRealm,dump,run,type RunSnapshot} from './index.js';

it.each(['sort','toSorted'].flatMap(method=>['call','convert'].map(hook=>({method,hook}))))('restores TypedArray.$method comparator $hook progress',async({method,hook})=>{
  const source=`const values=new Uint8Array([3,1,2]);const events=[];const result=values.${method}((a,b)=>{events.push([a,b]);${hook==='call'?'if(events.length===1)mark();':''}return ${hook==='convert'?'{valueOf(){if(events.length===1)mark();return a-b;}}':'a-b'};});return [[...result],[...values],result===values,events];`;
  const expected=[[1,2,3],method==='sort'?[1,2,3]:[3,1,2],method==='sort',[[3,1],[1,2],[3,2]]];
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));
    for(let cycle=0;cycle<2;cycle++){
      const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:expected});expect(mark).not.toHaveBeenCalled();
    }
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
});

it.each(['sort','toSorted'].flatMap(method=>[false,true].map(callback=>({method,callback}))))('advances TypedArray.$method with fresh budgets (callback $callback)',async({method,callback})=>{
  const source=`return [...new Uint8Array([3,1,2]).${method}(${callback?'(a,b)=>{effect(a,b);return a-b;}':''})];`;
  const effect=vi.fn();let snapshot:RunSnapshot|undefined;let result;
  for(let slice=0;slice<40;slice++){
    const task=run(source,{snapshot,bindings:{effect},budget:new Budget({maxSteps:8})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:[1,2,3]});expect(effect.mock.calls).toEqual(callback?[[3,1],[1,2],[3,2]]:[]);
});

it.each(['sort','toSorted'].flatMap(method=>['detach','shrink','nan','throw','bigint'].map(change=>({method,change}))))('restores TypedArray.$method after comparator $change',async({method,change})=>{
  const source=`const buffer=new ArrayBuffer(24,{maxByteLength:32});const values=new ${change==='bigint'?'BigInt64Array':'Float64Array'}(buffer);values.set(${change==='bigint'?'[3n,1n,2n]':'[3,1,2]'});let calls=0;let result;try{result=values.${method}((a,b)=>{if(++calls===1){${change==='detach'?'buffer.transfer();':change==='shrink'?'buffer.resize(8);':''}mark();}${change==='throw'?"throw 'bad';":`return ${change==='nan'?'NaN':'Number(a-b)'};`}})}catch(e){return [e,calls,values.length]}return [result.length?[...result]:[],values.length?[...values]:[],calls];`;
  const wanted=change==='bigint'?[1n,2n,3n]:change==='nan'?[3,1,2]:[1,2,3];
  const expected=change==='throw'?['bad',1,3]:[
    method==='sort'&&change==='detach'?[]:method==='sort'&&change==='shrink'?[1]:wanted,
    change==='detach'?[]:change==='shrink'?[method==='sort'?1:3]:method==='sort'?wanted:change==='bigint'?[3n,1n,2n]:[3,1,2],
    3
  ];
  const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  try{
    await entered.promise;await original.pause();const snapshot=JSON.parse(await dump(original));
    const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:expected});expect(mark).not.toHaveBeenCalled();
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
});

it.each(['sort','toSorted'])('preserves TypedArray.%s ordering across small budgets',async method=>{
  const source=`const result=new Float64Array([NaN,0,-0]).${method}();return [...result].map(x=>Number.isNaN(x)?'nan':Object.is(x,-0)?'-0':x);`;
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<80;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:3})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:['-0',0,'nan']});
});

it.each(['sort','toSorted'])('keeps TypedArray.%s stable across successive comparator checkpoints',async method=>{
  const source=`const result=new Uint8Array([21,11,22,12]).${method}((a,b)=>{mark(a,b);return Math.floor(a/10)-Math.floor(b/10);});return [...result];`;
  const calls:number[][]=[];let checkpoint:RunSnapshot|undefined;let completed;
  for(let cycle=0;cycle<8;cycle++){
    const entered=Promise.withResolvers<void>();const controller=new AbortController();
    const task=run(source,{snapshot:checkpoint,signal:controller.signal,bindings:{mark:(a:number,b:number)=>{calls.push([a,b]);entered.resolve();}}});
    const outcome=task.then(value=>({value}),error=>({error}));
    const first=await Promise.race([outcome,entered.promise.then(()=>undefined)]);
    if(first!==undefined){if('error' in first)throw first.error;completed=first.value;break;}
    await task.pause();checkpoint=JSON.parse(await dump(task));controller.abort();await outcome;
  }
  expect(completed).toMatchObject({ok:true,returnValue:[11,12,21,22]});
  expect(calls).toEqual([[21,11],[22,12],[11,12],[21,12],[21,22]]);
});

it('restores typed-array sorting inside a persistent realm',async()=>{
  const entered=Promise.withResolvers<void>();const realm=createRealm({bindings:{mark:()=>entered.resolve()}});
  const execution=realm.evaluate('globalThis.values=new Uint8Array([3,1,2]);let calls=0;values.sort((a,b)=>{if(++calls===1)mark();return a-b;});');
  try{
    await entered.promise;await realm.pause();const snapshot=JSON.parse(await dump(realm));
    const mark=vi.fn();const restored=createRealm({snapshot,bindings:{mark}});
    try{expect(await restored.evaluate('return [...values];')).toMatchObject({ok:true,returnValue:[1,2,3]});expect(mark).not.toHaveBeenCalled();}
    finally{await restored.close();}
  }finally{realm.resume();await execution;await realm.close();}
});
