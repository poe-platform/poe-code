import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each(['-0','-0.5'])('normalizes lastIndexOf fromIndex %s to positive zero',async index=>{
  const result=await run(`return new Uint8Array([1]).lastIndexOf(1,${index});`);
  expect(result.ok).toBe(true);expect(result.returnValue).toBe(0);
});

it.each(['-0','-0.5'])('restores a lastIndexOf scan from %s without retaining negative zero',async index=>{
  const source=`return new Uint8Array([1]).lastIndexOf(1,${index});`;
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<70;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result?.ok).toBe(true);expect(result?.returnValue).toBe(0);
});
