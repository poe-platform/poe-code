import {expect,it} from 'vitest';
import {Budget,declareHostOperation,dump,run,type RunSnapshot} from './index.js';

it('restores a compiled dynamic function with a one-step execution budget',async()=>{
  const source='return Function("mark","mark();return 7")(mark)';
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});
  await entered.promise;
  let snapshot:RunSnapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original))}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:7})}
  let result;
  for(let slice=0;slice<30;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1}),bindings:{mark:()=>{throw new Error('Repeated compiled prefix')}}});
    try{result=await task;break}catch(error){expect(error).toMatchObject({code:'budgetExceeded',budget:'steps'})}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:7});
});
