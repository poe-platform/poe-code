import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([
  ['exotic string hint',`let log='';const n=Date.parse({get [Symbol.toPrimitive](){log+='get;';return hint=>{log+=hint;return '1970-01-01'}}});return [log,n];`,['get;string',0]],
  ['ordinary fallback',`let log='';const n=Date.parse({toString(){log+='s';return {}},valueOf(){log+='v';return '1970-01-01'}});return [log,n];`,['sv',0]],
  ['abrupt coercion identity',`let calls=0;const reason={};try{Date.parse({toString(){calls++;throw reason}})}catch(e){return [calls,e===reason]}`,[1,true]],
  ['symbol rejection',`try{Date.parse(Symbol())}catch(e){return e.name}`,'TypeError'],
  ['invalid string',`return Number.isNaN(Date.parse('invalid'));`,true],
  ['primitive string',`return Date.parse('1970-01-01T00:00:00.000Z');`,0],
  ['object string coercion',`let calls=0;const n=Date.parse({toString(){calls++;return '1970-01-01T00:00:00.000Z'}});return [calls,n];`,[1,0]]
] as const)('retains Date.parse %s across checkpoints',async(_name,source,returnValue)=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<80;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue});
});

it('restores completed Date.parse coercion repeatedly at the saved character cursor',async()=>{
  const source=`let calls=0;const n=Date.parse({toString(){calls++;return '1970-01-01'}});return [calls,n];`;
  let snapshot:RunSnapshot|undefined;
  for(let slice=0;slice<60;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({budget:'steps'});
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    const heap=snapshot!.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==='reflection-frame'&&node.operation==='Date.parse'&&heap[node.state?.id]?.entries.index===3);
    if(frame===undefined)continue;
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:[1,0]});
    for(const index of [-1,11]){
      const invalid=structuredClone(snapshot)!;
      (invalid.heap as Record<string,any>)[frame.state.id].entries.index=index;
      await expect(run(source,{snapshot:invalid})).rejects.toThrow('Invalid');
    }
    return;
  }
  throw new Error('No Date.parse cursor checkpoint');
});
