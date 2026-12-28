import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each(['return Date.now();','return Date.now.bind(null)();','return Date.now.call(null,()=>1);','return Reflect.apply(Date.now,null,[()=>1]);','return new Proxy(Date.now,{})();','return await Promise.resolve().then(Date.now);'])('retains the Date.now clock call: %s',async(source)=>{
  let calls=0,snapshot:RunSnapshot|undefined,result;
  const clock={now:()=>{calls++;return 7},snapshot:()=>undefined};
  for(let slice=0;slice<40;slice++){
    const task=run(source,{snapshot,clock,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:7});
  expect(calls).toBe(1);
});


it('preserves completed clock reads and argument evaluation over later checkpoints',async()=>{
  const source=`let calls=0;const first=Date.now((calls++,()=>{}));const second=Date.now();return [first,second,calls];`;
  let reads=0,snapshot:RunSnapshot|undefined,result;
  const clock={now:()=>++reads,snapshot:()=>undefined};
  for(let slice=0;slice<80;slice++){
    const task=run(source,{snapshot,clock,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:[1,2,1]});
  expect(reads).toBe(2);
});


it('restores the pending clock call independently and validates its continuation',async()=>{
  const source='return Date.now();';
  let reads=0,snapshot:RunSnapshot|undefined;
  const clock={now:()=>{reads++;return 7},snapshot:()=>undefined};
  for(let slice=0;slice<40;slice++){
    const task=run(source,{snapshot,clock,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({budget:'steps'});
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    const heap=snapshot!.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==='reflection-frame'&&node.operation==='Date.now');
    if(frame===undefined)continue;
    expect(reads).toBe(0);
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,clock})).toMatchObject({ok:true,returnValue:7});
    expect(reads).toBe(2);
    frame.phase='read';
    await expect(run(source,{snapshot,clock})).rejects.toThrow('Invalid Date.now clock frame');
    expect(reads).toBe(2);
    return;
  }
  throw new Error('No Date.now checkpoint');
});
