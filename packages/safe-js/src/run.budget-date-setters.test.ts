import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([
  ['invalid receiver preserves conversion mutations',`const d=new Date(NaN);let calls=0;const result=d.setUTCSeconds({valueOf(){calls++;d.setTime(0);return 7}});return [Number.isNaN(result),d.getTime(),calls];`,[true,0,1]],
  ['abrupt second conversion',`const d=new Date(0);let log='';const reason={};try{d.setUTCSeconds({valueOf(){log+='s';return 2}},{valueOf(){log+='m';d.setTime(7);throw reason}})}catch(e){return [e===reason,d.getTime(),log]}`,[true,7,'sm']],
  ['missing argument',`const d=new Date(0);return [Number.isNaN(d.setTime()),Number.isNaN(d.getTime())];`,[true,true]],
  ['full year repairs invalid receiver',`const d=new Date(NaN);let calls=0;const result=d.setUTCFullYear({valueOf(){calls++;return 2000}});return [result,d.getTime(),calls];`,[946684800000,946684800000,1]],
  ['four components',`const d=new Date(0);let log='';const part=(tag,value)=>({valueOf(){log+=tag;return value}});const result=d.setUTCHours(part('h',1),part('m',2),part('s',3),part('u',4));return [result,d.getTime(),log];`,[3723004,3723004,'hmsu']],
  ['invalid receiver avoids conversion',`let calls=0;try{Date.prototype.setTime.call({},{valueOf(){calls++;return 1}})}catch(e){return [e instanceof TypeError,calls]}`,[true,0]],
  ['setTime',`const d=new Date(0);let calls=0;const result=d.setTime({valueOf(){calls++;return 7}});return [result,d.getTime(),calls];`,[7,7,1]],
  ['ordered components',`const d=new Date(0);let log='';const result=d.setUTCSeconds({valueOf(){log+='s';return 2}},{valueOf(){log+='m';return 3}});return [result,d.getTime(),log];`,[2003,2003,'sm']],
  ['receiver mutation during conversion',`const d=new Date(1000);let calls=0;const result=d.setUTCSeconds({valueOf(){calls++;d.setTime(60000);return 2}});return [result,d.getTime(),calls];`,[2000,2000,1]]
] as const)('retains Date setter %s across checkpoints',async(_name,source,returnValue)=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<120;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue});
});


it.each(['setTime','setDate','setFullYear','setYear','setHours','setMilliseconds','setMinutes','setMonth','setSeconds','setUTCDate','setUTCFullYear','setUTCHours','setUTCMilliseconds','setUTCMinutes','setUTCMonth','setUTCSeconds'])(
  'supports indirect %s calls across checkpoints',async name=>{
    const source=`const d=new Date(0);let calls=0;const result=Date.prototype.${name}.call(d,{valueOf(){calls++;return 2}});return [result===d.getTime(),calls];`;
    let snapshot:RunSnapshot|undefined,result;
    for(let slice=0;slice<80;slice++){
      const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
      try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
      snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
      expect(snapshot.execution).toBeDefined();
    }
    expect(result).toMatchObject({ok:true,returnValue:[true,1]});
  });

it('restores a partial setter without repeating completed conversions',async()=>{
  const source=`const d=new Date(0);let log='';const result=d.setUTCSeconds({valueOf(){log+='s';return 2}},{valueOf(){log+='m';return 3}});return [result,d.getTime(),log];`;
  let snapshot:RunSnapshot|undefined;
  for(let slice=0;slice<120;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({budget:'steps'});
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    const heap=snapshot!.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==='reflection-frame'&&node.operation==='Date.setUTCSeconds'&&heap[heap[node.state.id].entries.parts.id].items.length===1);
    if(frame===undefined)continue;
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:[2003,2003,'sm']});
    for (const invalid of ['complete', 'missing conversion', 1.5, 9e15, {kind:'number',value:'Infinity'}, {kind:'number',value:'-0'}]) {
      const changed=structuredClone(snapshot)!;
      const records=changed.heap as Record<string,any>;
      const saved=records[frame.state.id].entries;
      if(invalid==='complete')records[saved.parts.id].items=[2,99];
      else if(invalid==='missing conversion'){
        const current=Object.values(records).find(node=>node.kind==='reflection-frame'&&node.operation==='Date.setUTCSeconds')!;
        delete current.conversion;
      }else saved.time=invalid;
      await expect.soft(run(source,{snapshot:changed}),JSON.stringify(invalid)).rejects.toThrow('Invalid');
    }
    return;
  }
  throw new Error('No partial setter checkpoint');
});
