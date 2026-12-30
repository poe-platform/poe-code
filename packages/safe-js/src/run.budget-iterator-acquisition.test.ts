import {expect,it} from 'vitest';
import {Budget,dump,run} from './index.js';

it.each([
  {name:'for-of',body:'let n=0;for(const x of it)n+=x;return [n,events]'},
  {name:'for-await-of',asynchronous:true,body:'let n=0;for await(const x of it)n+=x;return [n,events]'},
  {name:'spread',body:'return [[...it][0],events]'},
  {name:'destructuring',closes:true,body:'const [x]=it;return [x,events]'},
  {name:'delegation',body:'function* f(){yield* it}return [f().next().value,events]'}
])('retains Proxy iterator acquisition across two-step slices ($name)',async({asynchronous,body,closes})=>{
  const source=`const events=[];await 0;let index=0;const target={[Symbol.iterator](){return this},next(){return {done:index++>0,value:7}}};
    const it=new Proxy(target,{get(t,k,r){events.push(String(k));return Reflect.get(t,k,r)}});
    ${body}`;
  const expected={ok:true,returnValue:[7,[...(asynchronous?['Symbol(Symbol.asyncIterator)']:[]),'Symbol(Symbol.iterator)','next',...(closes?['return']:[])]]};
  const original=run(source);
  let snapshot=JSON.parse(await dump(original)),result;
  expect(await original).toMatchObject(expected);
  for(let slice=0;slice<60;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}
    catch(error){expect(error).toMatchObject({code:'budgetExceeded',budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each([
  {name:'nested traps',target:'new Proxy(base,{get(t,k,r){events.push("inner");return Reflect.get(t,k,r)}})',trap:'events.push("outer");return Reflect.get(t,k,r)',events:['outer','inner','factory','next']},
  {name:'forwarded getter',target:'base',trap:'return Reflect.get(t,k,r)',events:['method','factory','next'],getter:true},
  {name:'throwing trap',target:'base',trap:'events.push("throw");throw 7',events:['throw'],throws:true},
  {name:'invariant failure',target:'Object.freeze(base)',trap:'events.push("trap");return null',events:['trap'],throws:true}
])('retains $name during iterator acquisition',async({target,trap,events,getter,throws})=>{
  const source=`const events=[];await 0;
    function factory(){events.push("factory");return {get next(){events.push("next");delete this.next;return ()=>({done:true})}}}
    const base={${getter?'get [Symbol.iterator](){events.push("method");delete this[Symbol.iterator];return factory}':'[Symbol.iterator]:factory'}};
    const it=new Proxy(${target},{get(t,k,r){${trap}}});
    try{[...it];return [false,events]}catch(e){return [e===7||e instanceof TypeError,events]}`;
  const expected={ok:true,returnValue:[!!throws,events]};
  const original=run(source);
  let snapshot=JSON.parse(await dump(original)),result,forked=false;
  expect(await original).toMatchObject(expected);
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}
    catch(error){expect(error).toMatchObject({code:'budgetExceeded',budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
    if(!forked&&Object.values(snapshot.heap??{}).some(node=>{
      const states=(node as {expressionStates?:Record<string,{kind:string;call?:unknown}>}).expressionStates;
      return Object.values(states??{}).some(state=>state.kind==='iterator-acquire'&&state.call);
    })){
      const before=JSON.stringify(snapshot);
      for(let fork=0;fork<2;fork++)expect(await run(source,{snapshot})).toMatchObject(expected);
      expect(JSON.stringify(snapshot)).toBe(before);
      forked=true;
    }
  }
  expect(result).toMatchObject(expected);
  expect(forked).toBe(true);
});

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

it("advances inherited Proxy iterator lookup with one step per slice",async()=>{
  const source=`const log=[];const proto=new Proxy({[Symbol.iterator](){log.push("factory");let i=0;return {next(){return {done:i>0,value:i++}}}}},
    {get(t,k,r){log.push(typeof k==="symbol"?"iterator":k);return Reflect.get(t,k,r)}});
    const value=Object.create(proto);await 0;return [[...value],log]`;
  const expected={ok:true,returnValue:[[0],["iterator","factory"]]};
  const live=run(source);let snapshot=JSON.parse(await dump(live)),result;
  expect(await live).toMatchObject(expected);
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"})}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});
