import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([
  ['later abrupt conversion',`let log='';const reason={};try{Date.UTC({valueOf(){log+='y';return 2000}},{valueOf(){log+='m';throw reason}})}catch(e){return [log,e===reason]}`,['ym',true]],
  ['NaN still converts later parts',`let calls=0;const n=Date.UTC(NaN,{valueOf(){calls++;return 0}});return [calls,Number.isNaN(n)];`,[1,true]],
  ['infinity still converts later parts',`let calls=0;const n=Date.UTC(Infinity,{valueOf(){calls++;return 0}});return [calls,Number.isNaN(n)];`,[1,true]],
  ['ignored eighth argument',`let calls=0;const n=Date.UTC(2000,0,1,0,0,0,0,{valueOf(){calls++;return 1}});return [calls,n];`,[0,946684800000]],
  ['BigInt rejection after completed coercion',`let calls=0;try{Date.UTC({valueOf(){calls++;return 2000}},1n)}catch(e){return [calls,e.name]}`,[1,'TypeError']],
  ['empty and default month',`return [Number.isNaN(Date.UTC()),Date.UTC(2000)];`,[true,946684800000]],
  ['year conversion',`let calls=0;const n=Date.UTC({valueOf(){calls++;return 2000}},0);return [calls,n];`,[1,946684800000]],
  ['ordered component conversion',`let log='';const n=Date.UTC({valueOf(){log+='y';return 2000}},{valueOf(){log+='m';return 0}},{valueOf(){log+='d';return 2}});return [log,n];`,['ymd',946771200000]]
] as const)('retains Date.UTC %s across checkpoints',async(_name,source,returnValue)=>{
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

it('restores saved UTC components without repeating earlier coercion',async()=>{
  const source=`let log='';const n=Date.UTC({valueOf(){log+='y';return 2000}},{valueOf(){log+='m';return 0}});return [log,n];`;
  let snapshot:RunSnapshot|undefined;
  for(let slice=0;slice<90;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({budget:'steps'});
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    const heap=snapshot!.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==='reflection-frame'&&node.operation==='Date.UTC'&&heap[heap[node.state?.id]?.entries.parts?.id]?.items.length===1);
    if(frame===undefined)continue;
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:['ym',946684800000]});
    const invalid=structuredClone(snapshot)!;
    const nodes=invalid.heap as Record<string,any>;
    nodes[nodes[frame.state.id].entries.parts.id].items[0]='2000';
    await expect(run(source,{snapshot:invalid})).rejects.toThrow('Invalid');
    return;
  }
  throw new Error('No saved Date.UTC component');
});
