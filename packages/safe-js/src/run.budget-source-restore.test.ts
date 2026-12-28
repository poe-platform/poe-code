import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run,type RunSnapshot} from "./index.js";

it.each([
  {sourceType:"module" as const, source:'mark(); export const result=7;', value:{result:7}, steps:8},
  {sourceType:"function" as const, source:'const pattern=/a/;mark();return 7;', value:7, steps:1}
])("reconstructs $sourceType source before resuming execution within $steps steps",async({sourceType,source,value,steps})=>{
  const entered=Promise.withResolvers<void>();
  const original=run(source,{...(sourceType==="module"?{sourceType}:{}),bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;
  let snapshot:RunSnapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original))}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:value})}
  let result;
  for(let slice=0;slice<30;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:steps}),bindings:{mark:()=>{throw new Error("Repeated completed prefix")}}});
    try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({code:"budgetExceeded",budget:"steps"})}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution??snapshot.moduleGraph).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:value});
});
