import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([
  ['indirect getTime',`const d=new Date(7);return Date.prototype.getTime.call(d);`,7],
  ['bound getTime',`const d=new Date(7);return Date.prototype.getTime.bind(d)();`,7],
  ['indirect valueOf',`const d=new Date(7);return Date.prototype.valueOf.call(d);`,7],
  ['indirect ISO formatting',`const d=new Date(0);return Date.prototype.toISOString.call(d);`,'1970-01-01T00:00:00.000Z']
] as const)('resumes %s under one-step budgets',async(_name,source,returnValue)=>{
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

it('bounds guest loops containing native Date reads',async()=>{
  await expect(run('const d=new Date(7);for(;;)Date.prototype.getTime.call(d);',{
    budget:new Budget({maxSteps:50})
  })).rejects.toMatchObject({budget:'steps'});
});
