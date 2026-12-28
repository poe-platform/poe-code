import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each(['Date.parse(text)','new Date(text).getTime()'])('parses valid long Date input with %s',async(expression)=>{
  const text=' '.repeat(4096)+'1970-01-01';
  expect(await run(`return ${expression};`,{bindings:{text}})).toMatchObject({ok:true,returnValue:0});
});

it('enforces the caller string budget for Date input',async()=>{
  await expect(run(`return Date.parse('x'.repeat(5000));`,{budget:new Budget({stringLength:4096})})).rejects.toMatchObject({budget:'stringLength'});
});

it('resumes parsing a long input under the caller step budget',async()=>{
  const text=' '.repeat(4096)+'1970-01-01';
  const source='return Date.parse(text);';
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<4;slice++){
    const task=run(source,{bindings:{text},snapshot,budget:new Budget({maxSteps:2000})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(snapshot).toBeDefined();
  expect(result).toMatchObject({ok:true,returnValue:0});
});
