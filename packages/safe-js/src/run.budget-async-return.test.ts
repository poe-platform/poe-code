import {expect,it} from 'vitest';
import {Budget,dump,run} from './index.js';

it.each([1,2])('advances async return prototype inspection with %i steps per slice', async steps => {
  const source='async function f(){return Object.create(Object.create(Object.create(null)))}const value=await f();return typeof value;';
  let snapshot;
  let result;
  for(let slice=0;slice<45;slice++) {
    const execution=run(source,{snapshot,budget:new Budget({maxSteps:steps})});
    try{result=await execution;break;}catch(error){expect(error).toMatchObject({code:'budgetExceeded',budget:'steps'});}
    snapshot=JSON.parse(await dump(execution,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:'object'});
});

it.each([8,9,10,11,12,13])('retains a completed async return at step %i',async steps=>{
  const source='async function f(){return {x:7}}return await f()';
  const execution=run(source,{budget:new Budget({maxSteps:steps})});
  let result;
  try{result=await execution}catch(error){
    expect(error).toMatchObject({code:'budgetExceeded',budget:'steps'});
    const snapshot=JSON.parse(await dump(execution,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
    result=await run(source,{snapshot,budget:new Budget({maxSteps:100})});
  }
  expect(result).toMatchObject({ok:true,returnValue:{x:7}});
});
