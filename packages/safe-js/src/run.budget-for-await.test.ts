import {expect, it} from "vitest";
import {Budget, dump, run} from "./index.js";

it.each([14,15,20,21])("retains async-from-sync iteration at step %i", async steps => {
  const source="let sum=0;for await(const x of [1,2,3])sum+=x;return sum;";
  const execution=run(source,{budget:new Budget({maxSteps:steps})});
  await expect(execution).rejects.toMatchObject({code:"budgetExceeded",budget:"steps"});
  const snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:6});
});

it.each([1,2])("advances async-from-sync iteration without repeating effects with %i steps", async steps => {
  const source = "let calls=0;const value={get then(){calls++;return resolve=>resolve(3);}};let sum=0;for await(const x of [value,value])sum+=x;return [sum,calls];";
  let snapshot;
  let result;
  for(let slice=0;slice<80;slice++) {
    const execution=run(source,{snapshot,budget:new Budget({maxSteps:steps})});
    try{result=await execution;break;}catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:[6,2]});
});
