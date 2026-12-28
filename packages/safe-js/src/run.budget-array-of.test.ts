import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([
  ['ordinary array',`return Array.of(7,8);`,[7,8]],
  ['custom constructor',`let log='';function C(n){log+='c'+n;return new Proxy({}, {defineProperty(t,k,d){log+='d'+k;return Reflect.defineProperty(t,k,d)}})}const a=Array.of.call(C,7);return [log,a[0],a.length];`,['c1d0dlength',7,1]],
  ['typed conversion',`let calls=0;const a=new BigInt64Array(1);function C(){return a}try{Array.of.call(C,{valueOf(){calls++;return '12345'}})}catch(e){return [calls,a[0]===12345n,e.name]}`,[1,true,'TypeError']]
] as const)('retains Array.of %s across checkpoints',async(_name,source,returnValue)=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<160;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue});
});

it.each([
  ['derived Array',`class C extends Array{}const a=Array.of.call(C,7);return [a instanceof C,a.length,a[0]];`,[true,1,7]],
  ['bound constructor',`function C(prefix,n){this.label=prefix+n}const a=Array.of.call(C.bind(null,'n'),7);return [a.label,a.length,a[0]];`,['n1',1,7]],
  ['empty construction',`let log='';function C(n){log+='c'+n}const a=Array.of.call(C);return [log,a.length];`,['c0',0]],
  ['nonconstructor receiver',`return Array.of.call(null,7);`,[7]],
  ['retained aliases',`const x={},s=Symbol();const a=Array.of(x,x,s);return [a[0]===x,a[1]===x,a[2]===s];`,[true,true,true]],
  ['abrupt definition',`let log='';function C(){log+='c';return new Proxy({}, {defineProperty(t,k,d){log+=k;throw 7}})}try{Array.of.call(C,1,2)}catch(e){return [log,e]}`,['c0',7]],
  ['length setter',`let log='';function C(){Object.defineProperty(this,'length',{set(n){log+='l'+n}})}const a=Array.of.call(C,7);return [log,a[0]];`,['l1',7]],
  ['readonly length after elements',`let a;function C(){a=this;Object.defineProperty(this,'length',{value:0})}try{Array.of.call(C,7)}catch(e){return [a[0],a.length,e.name]}`,[7,0,'TypeError']],
  ['BigInt boolean cost',`let calls=0;const a=new BigUint64Array(1);function C(){return a}try{Array.of.call(C,{valueOf(){calls++;return true}})}catch(e){return [calls,a[0]===1n,e.name]}`,[1,true,'TypeError'],8]
] as const)('preserves Array.of %s through checkpoints',async(_name,source,returnValue,maxSteps=1)=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<160;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue});
});

it('restores Array.of after construction repeatedly without constructing again',async()=>{
  const source=`let log='';function C(){log+='c';return new Proxy({}, {defineProperty(t,k,d){log+=k;return Reflect.defineProperty(t,k,d)}})}const a=Array.of.call(C,7);return [log,a[0],a.length];`;
  let snapshot:RunSnapshot|undefined;
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({budget:'steps'});
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    const heap=snapshot!.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==='reflection-frame'&&node.operation==='Array.of'&&heap[node.state?.id]?.entries.phase==='define');
    if(frame===undefined)continue;
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:['c0length',7,1]});
    return;
  }
  throw new Error('No Array.of definition checkpoint');
});
