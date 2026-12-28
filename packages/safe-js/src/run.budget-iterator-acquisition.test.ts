import {expect,it} from 'vitest';
import {Budget,dump,run} from './index.js';

it.each([
  {name: 'for-of', body: 'for(const x of it){}', steps: 21},
  {name: 'destructuring', body: 'const [x]=it;', steps: 21},
  {name: 'Promise.all', body: 'await Promise.all(it);', steps: 25},
  {name: 'Map', body: 'new Map(it);', steps: 24},
  {name: 'Set', body: 'new Set(it);', steps: 24}
])('does not repeat the $name iterator factory after budget exhaustion', async ({body, steps}) => {
  const source = `let calls=0;const proto={next(){return {done:true,value:undefined}}};const it={[Symbol.iterator](){calls++;return Object.create(proto)}};${body}return calls;`;
  const execution = run(source, {budget: new Budget({maxSteps: steps})});
  await expect(execution).rejects.toMatchObject({code: 'budgetExceeded', budget: 'steps'});
  const snapshot = JSON.parse(await dump(execution, {onFailure: 'checkpoint'}));
  expect(snapshot.execution).toBeDefined();
  expect(await run(source, {snapshot})).toMatchObject({ok: true, returnValue: 1});
});

it.each([8,9,13])('checkpoints iterator acquisition at step %i',async steps=>{
  const source='let n=0;for(const x of [1,2,3])n+=x;return n';
  const execution=run(source,{budget:new Budget({maxSteps:steps})});
  await expect(execution).rejects.toMatchObject({code:'budgetExceeded',budget:'steps'});
  const snapshot=JSON.parse(await dump(execution,{onFailure:'checkpoint'}));
  expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot,budget:new Budget({maxSteps:100})})).toMatchObject({ok:true,returnValue:6});
});

it.each([
  ['for-of','let n=0;for(const x of iterable)n+=x;return [n,events]'],
  ['spread','return [[...iterable],events]'],
  ['destructuring','const [x,y]=iterable;return [[x,y],events]'],
  ['sync function','return (function(){return [[...iterable],events]})()'],
  ['async function','return await (async function(){return [[...iterable],events]})()'],
])('retains iterator lookup and factory effects across %s budget slices',async(name,body)=>{
  const source=`const events=[];const iterable={get [Symbol.iterator](){events.push('method');return function(){events.push('factory');let n=0;return {get next(){events.push('next');return ()=>({value:++n,done:n>2})}}}}};${body}`;
  let snapshot;
  let result;
  for(let slice=0;slice<40;slice++){
    const execution=run(source,{snapshot,budget:new Budget({maxSteps:10})});
    try{result=await execution;break}catch(error){expect(error).toMatchObject({code:'budgetExceeded',budget:'steps'})}
    snapshot=JSON.parse(await dump(execution,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:[name==='for-of'?3:[1,2],['method','factory','next']]});
});

it.each([
  {name: 'array', source:'let n=0;for(const x of [1,2])n+=x;return n', expected:3},
  {name: 'string', source:'let out="";for(const c of "a😀b")out+=c;return out', expected:'a😀b'}
].flatMap(test => [1,2].map(steps => ({...test, steps}))))('advances $name iterator acquisition with $steps steps per slice',async({source,expected,steps})=>{
  let snapshot;
  let result;
  for(let slice=0;slice<40;slice++){
    const execution=run(source,{snapshot,budget:new Budget({maxSteps:steps})});
    try{result=await execution;break}catch(error){expect(error).toMatchObject({code:'budgetExceeded',budget:'steps'})}
    snapshot=JSON.parse(await dump(execution,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});

it.each([
  {name:"for-of",body:"for(const x of iterable){}",steps:17},
  {name:"destructuring",body:"const [x]=iterable;",steps:17},
  {name:"Promise.all",body:"await Promise.all(iterable);",steps:21},
  {name:"Map",body:"new Map(iterable);",steps:20}
])("retains a generator returned by an iterator factory in $name",async({body,steps})=>{
  const source=`let calls=0;function* g(){yield [1,2];}const iterable={[Symbol.iterator](){calls++;return g();}};${body}return calls;`;
  const execution=run(source,{budget:new Budget({maxSteps:steps})});
  await expect(execution).rejects.toMatchObject({code:"budgetExceeded",budget:"steps"});
  const snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:1});
});
