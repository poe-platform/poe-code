import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';
import {createObjectArrayGlobals} from './interp/globals/object-array.js';

it.each([
  ['derived Array',`class C extends Array{}const a=new C(1);return [a instanceof C,a.length];`,[true,1]],
  ['newTarget prototype',`let calls=0;const proto={};const C=new Proxy(function(){},{get(t,k,r){if(k==='prototype'){calls++;return proto}return Reflect.get(t,k,r)}});const a=Reflect.construct(Array,[7,8],C);return [calls,Object.getPrototypeOf(a)===proto,a.length,a[0],a[1]];`,[1,true,2,7,8]],
  ['primitive newTarget prototype fallback',`function C(){}C.prototype=7;const a=Reflect.construct(Array,[2],C);return [Object.getPrototypeOf(a)===Array.prototype,a.length];`,[true,2]],
  ['prototype read before invalid length',`let calls=0;const C=new Proxy(function(){},{get(t,k,r){if(k==='prototype')calls++;return Reflect.get(t,k,r)}});try{Reflect.construct(Array,[-1],C)}catch(e){return [calls,e.name]}`,[1,'RangeError']],
  ['abrupt prototype read',`let calls=0;const reason={};const C=new Proxy(function(){},{get(t,k,r){if(k==='prototype'){calls++;throw reason}return Reflect.get(t,k,r)}});try{Reflect.construct(Array,[-1],C)}catch(e){return [calls,e===reason]}`,[1,true]],
  ['object argument identity',`const x={valueOf(){throw 1}};const a=Array(x);return [a.length,a[0]===x];`,[1,true]],
  ['ordinary construction',`const a=new Array(3);return [a.length,0 in a];`,[3,false]]
] as const)('preserves Array construction %s across checkpoints',async(_name,source,returnValue)=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<130;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue});
});

it('keeps ordinary Array SDK calls synchronous',()=>{
  const {Array:constructor}=createObjectArrayGlobals({budget:new Budget()});
  const result=constructor.call([1,2]);
  expect(result).not.toBeInstanceOf(Promise);
  expect(result).toEqual([1,2]);
});

it('restores Array prototype installation repeatedly without reading newTarget again',async()=>{
  const source=`let calls=0;const proto={};const C=new Proxy(function(){},{get(t,k,r){if(k==='prototype'){calls++;return proto}return Reflect.get(t,k,r)}});const a=Reflect.construct(Array,[7],C);return [calls,Object.getPrototypeOf(a)===proto,a.length];`;
  let snapshot:RunSnapshot|undefined;
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({budget:'steps'});
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    const heap=snapshot!.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==='reflection-frame'&&node.operation==='Array.create'&&heap[node.state?.id]?.entries.phase==='install');
    if(frame===undefined)continue;
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:[1,true,7]});
    return;
  }
  throw new Error('No Array prototype installation checkpoint');
});
