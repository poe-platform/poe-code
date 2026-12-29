import {expect,it,vi} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from '../index.js';

it.each([
  {kind:'Set',expression:'[...values]',expected:[1,2]},
  {kind:'Map',expression:'[...values]',expected:[[1,1],[2,2]]},
  {kind:'Set',expression:'Array.from(values)',expected:[1,2]},
  {kind:'Map',expression:'Array.from(values)',expected:[[1,1],[2,2]]},
  {kind:'Set',expression:'[...new Set(values)]',expected:[1,2]},
  {kind:'Map',expression:'[...new Map(values)]',expected:[[1,1],[2,2]]},
  {kind:'Set',expression:'[...new Set().union(values)]',expected:[1,2]}
])('observes $kind iterator next overrides in $expression',async({kind,expression,expected})=>{
  const result=await run(`const values=new ${kind}(${kind==='Set'?'[1,2]':'[[1,1],[2,2]]'});const proto=Object.getPrototypeOf(values[Symbol.iterator]());const original=proto.next;let gets=0,calls=0;
    Object.defineProperty(proto,'next',{get(){gets++;return function(){calls++;return original.call(this);};}});
    const result=${expression};return [result,gets,calls];`);
  const twice=expression==='[...new Set(values)]'||expression==='[...new Map(values)]'||expression.includes('.union(');
  expect(result).toMatchObject({ok:true,returnValue:[expected,twice?2:1,twice?6:3]});
});

it.each(['Set','Map'])('restores a %s iterator next getter without repeating it',async kind=>{
  const source=`const values=new ${kind}(${kind==='Set'?'[1,2]':'[[1,1],[2,2]]'});const proto=Object.getPrototypeOf(values[Symbol.iterator]());const original=proto.next;let gets=0,calls=0;
    Object.defineProperty(proto,'next',{get(){gets++;mark();return function(){calls++;return original.call(this);};}});return [[...values],gets,calls];`;
  const expected=[kind==='Set'?[1,2]:[[1,1],[2,2]],1,3];const entered=Promise.withResolvers<void>();const original=run(source,{bindings:{mark:()=>entered.resolve()}});
  const raced=await Promise.race([entered.promise.then(()=>true),original.then(()=>false)]);
  expect(raced).toBe(true);
  try{
    await original.pause();const snapshot=JSON.parse(await dump(original));
    for(let cycle=0;cycle<2;cycle++){
      const mark=vi.fn();expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:expected});expect(mark).not.toHaveBeenCalled();
    }
  }finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
});

it('closes a built-in Set iterator through its overridden return method',async()=>{
  expect(await run(`const proto=Object.getPrototypeOf(new Set().values());const events=[];
    Object.defineProperty(proto,'return',{get(){events.push('get');return function(){events.push('return');return {};};}});
    const result=new Set([1]).isSupersetOf(new Set([2]));return [result,events];`))
    .toMatchObject({ok:true,returnValue:[false,['get','return']]});
});

it.each(['Set','Map'])('preserves overridden %s iteration under one-step budgets',async kind=>{
  const source=`const values=new ${kind}(${kind==='Set'?'[1]':'[[1,1]]'});const proto=Object.getPrototypeOf(values[Symbol.iterator]());const original=proto.next;let calls=0;proto.next=function(){calls++;effect();return original.call(this);};return [[...values],calls];`;
  const effect=vi.fn();let snapshot:RunSnapshot|undefined;let result;
  for(let slice=0;slice<160;slice++){
    const task=run(source,{snapshot,bindings:{effect},budget:new Budget({maxSteps:1})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:[kind==='Set'?[1]:[[1,1]],2]});expect(effect).toHaveBeenCalledTimes(2);
});
