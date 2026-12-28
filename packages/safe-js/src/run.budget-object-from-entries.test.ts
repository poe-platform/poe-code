import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([
  ['non-callable next',`let calls=0;try{Object.fromEntries({[Symbol.iterator](){calls++;return {next:42}}})}catch(e){return [calls,e.name]}`,[1,'TypeError']],
  ['invalid entry closes',`let log='';const it={next(){log+='n';return {value:7}},get return(){log+='g';return function(){log+='r';return {}}}};try{Object.fromEntries({[Symbol.iterator](){return it}})}catch(e){return [log,e.name]}`,['ngr','TypeError']],
  ['key getter failure closes',`let log='';const reason={};const it={next(){return {value:{get 0(){log+='k';throw reason}}}},get return(){log+='g';return function(){log+='r';throw 7}}};try{Object.fromEntries({[Symbol.iterator](){return it}})}catch(e){return [log,e===reason]}`,['kgr',true]],
  ['value getter before key conversion',`let log='';const entry={get 0(){log+='k';return {toString(){log+='c';return 'a'}}},get 1(){log+='v';return 7}};const r=Object.fromEntries([entry]);return [log,r.a];`,['kvc',7]],
  ['conversion failure closes',`let log='';function* input(){try{yield [{toString(){log+='c';throw undefined}},7]}finally{log+='f'}}try{Object.fromEntries(input())}catch(e){return [log,e===undefined]}`,['cf',true]],
  ['next failure does not close',`let log='';const it={next(){log+='n';throw 7},return(){log+='r';return {}}};try{Object.fromEntries({[Symbol.iterator](){return it}})}catch(e){return [log,e]}`,['n',7]],
  ['done failure does not close',`let log='';const it={next(){return {get done(){log+='d';throw 7}}},return(){log+='r';return {}}};try{Object.fromEntries({[Symbol.iterator](){return it}})}catch(e){return [log,e]}`,['d',7]],
  ['value failure does not close',`let log='';const it={next(){return {get value(){log+='v';throw 7}}},return(){log+='r';return {}}};try{Object.fromEntries({[Symbol.iterator](){return it}})}catch(e){return [log,e]}`,['v',7]],
  ['symbol and duplicate keys',`const s=Symbol(),x={};const r=Object.fromEntries([[s,x],['a',x],['a',7],['__proto__',x]]);return [r[s]===x,r.a,r.__proto__===x,Object.getPrototypeOf(r)===Object.prototype];`,[true,7,true,true]],
  ['Map entries',`return Object.fromEntries(new Map([['a',1]]));`,{a:1}],
  ['Set entries',`return Object.fromEntries(new Set([['a',1]]));`,{a:1}],
  ['undefined entry fields',`const r=Object.fromEntries([{}]);return [Object.hasOwn(r,'undefined'),r.undefined===undefined];`,[true,true]],
  ['ordinary entries',`return Object.fromEntries([['a',1],['b',2]]);`,{a:1,b:2}],
  ['key coercion',`let calls=0;const key={toString(){calls++;return 'a'}};const r=Object.fromEntries([[key,2]]);return [r.a,calls];`,[2,1]],
  ['iterator acquisition',`let calls=0;const input={get [Symbol.iterator](){calls++;return function(){calls++;return [['a',7]][Symbol.iterator]()}}};const r=Object.fromEntries(input);return [r.a,calls];`,[7,2]]
] as const)('retains Object.fromEntries %s across checkpoints',async(_name,source,returnValue)=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue});
});

it('restores Object.fromEntries cleanup repeatedly without repeating its return getter',async()=>{
  const source=`let log='';const reason={};const it={next(){return {value:{get 0(){throw reason}}}},get return(){log+='g';return function(){log+='r';return {}}}};try{Object.fromEntries({[Symbol.iterator](){return it}})}catch(e){return [log,e===reason]}`;
  let snapshot:RunSnapshot|undefined;
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({budget:'steps'});
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    const heap=snapshot!.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==='reflection-frame'&&node.operation==='Object.fromEntries'&&heap[node.state?.id]?.entries.phase==='close');
    if(frame===undefined)continue;
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:['gr',true]});
    return;
  }
  throw new Error('No Object.fromEntries cleanup checkpoint');
});
