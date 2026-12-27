import {expect, it} from "vitest";
import {Budget, dump, run} from "./index.js";

it.each([
  'let i=0;while(i++<200){}throw new TypeError("finished");',
  'await 0;let i=0;while(i++<200){}throw new TypeError("finished");',
  'export default function(){let i=0;while(i++<200){}throw new TypeError("finished")}',
  'export default async function(){await 0;let i=0;while(i++<200){}throw new TypeError("finished")}'
])("restores a terminal throw without executing its completed prefix: %s",async source=>{
  const execution=run(source,{entryPointArgs:[]});
  await expect(execution).rejects.toMatchObject({name:'TypeError',message:'finished'});
  let snapshot=JSON.parse(await dump(execution,{onFailure:'checkpoint'}));
  expect(snapshot.pendingAwaits).toBeUndefined();
  expect(snapshot.loopIterations).toBeUndefined();
  for(let cycle=0;cycle<2;cycle++){
    const restored=run(source,{snapshot,entryPointArgs:[],budget:new Budget({maxSteps:50})});
    await expect(restored).rejects.toMatchObject({name:'TypeError',message:'finished'});
    snapshot=JSON.parse(await dump(restored,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
    expect(snapshot.pendingAwaits).toBeUndefined();
    expect(snapshot.loopIterations).toBeUndefined();
  }
});
