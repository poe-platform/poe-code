import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([
  ['primitive number',`return new Date(7).getTime();`,7],
  ['ordered components',`let log='';const d=new Date({valueOf(){log+='y';return 2000}},{valueOf(){log+='m';return 0}});return [log,d.getFullYear(),d.getMonth()];`,['ym',2000,0]],
  ['branded Date copy ignores coercion',`let calls=0;const input=new Date(7);Object.defineProperty(input,Symbol.toPrimitive,{value(){calls++;return 9}});return [new Date(input).getTime(),calls];`,[7,0]],
  ['derived Date',`class D extends Date{}const d=new D(7);return [d instanceof D,d instanceof Date,d.getTime()];`,[true,true,7]],
  ['bound Date',`const D=Date.bind(null,7);return new D().getTime();`,7],
  ['abrupt coercion',`let calls=0;const reason={};try{new Date({valueOf(){calls++;throw reason}})}catch(e){return [calls,e===reason]}`,[1,true]],
  ['default hint',`let hint;const d=new Date({[Symbol.toPrimitive](h){hint=h;return 7}});return [hint,d.getTime()];`,['default',7]],
  ['invalid Date',`return Number.isNaN(new Date(undefined).getTime());`,true],
  ['primitive conversion',`let calls=0;const d=new Date({valueOf(){calls++;return 0}});return [calls,d.getTime()];`,[1,0]],
  ['string parsing',`let calls=0;const d=new Date({toString(){calls++;return '1970-01-01'}});return [calls,d.getTime()];`,[1,0]],
  ['newTarget prototype',`let calls=0;const p={};const C=new Proxy(function(){},{get(t,k){if(k==='prototype'){calls++;return p}return t[k]}});const d=Reflect.construct(Date,[0],C);return [calls,Object.getPrototypeOf(d)===p,Date.prototype.getTime.call(d)];`,[1,true,0]]
] as const)('retains Date construction %s across checkpoints',async(_name,source,returnValue)=>{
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

it.each([
  ['constructor','return new Date().getTime();',7],
  ['call','return typeof Date();','string'],
  ['promise callback','return typeof(await Promise.resolve(0).then(Date));','string'],
  ['proxy promise callback','return typeof(await Promise.resolve(0).then(new Proxy(Date,{})));','string']
] as const)('reads the clock once through Date %s checkpoints',async(_name,source,returnValue)=>{
  let calls=0,snapshot:RunSnapshot|undefined,result;
  const clock={now:()=>{calls++;return 7},snapshot:()=>undefined};
  for(let slice=0;slice<40;slice++){
    const task=run(source,{snapshot,clock,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue});
  expect(calls).toBe(1);
});

it('restores Date prototype installation without repeating conversion or lookup',async()=>{
  const source=`let log='';const p={};const C=new Proxy(function(){},{get(t,k){if(k==='prototype'){log+='p';return p}return t[k]}});const d=Reflect.construct(Date,[{valueOf(){log+='v';return 7}}],C);return [log,Object.getPrototypeOf(d)===p,Date.prototype.getTime.call(d)];`;
  let snapshot:RunSnapshot|undefined;
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({budget:'steps'});
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    const heap=snapshot!.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==='reflection-frame'&&node.operation==='Date.create'&&heap[node.state?.id]?.entries.phase==='install');
    if(frame===undefined)continue;
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:['vp',true,7]});
    const invalid=structuredClone(snapshot)!;
    (invalid.heap as Record<string,any>)[frame.state.id].entries.time='7';
    await expect(run(source,{snapshot:invalid})).rejects.toThrow('Invalid');
    return;
  }
  throw new Error('No Date prototype installation checkpoint');
});

it.each([
  ['return new Date().getTime();',true],
  ['return Date();',false],
  ['return Reflect.construct(Date,[]).getTime();',true],
  ['return Date.call(null);',false],
  ['return await Promise.resolve(0).then(Date);',false]
] as const)('rejects a mismatched Date call mode in %s',async(source,constructing)=>{
  const clock={now:()=>7,snapshot:()=>undefined};
  let snapshot:RunSnapshot|undefined;
  for(let slice=0;slice<50;slice++){
    const task=run(source,{snapshot,clock,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({budget:'steps'});
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    const heap=snapshot!.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==='reflection-frame'&&node.operation==='Date.create');
    if(frame===undefined)continue;
    heap[frame.state.id].entries=constructing?{phase:'clock'}:{phase:'time',index:0};
    await expect(run(source,{snapshot,clock})).rejects.toThrow('Invalid Date construction call mode');
    return;
  }
  throw new Error('No Date call checkpoint');
});
