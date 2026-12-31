import {expect, it} from "vitest";
import {Budget, dump, run} from "./index.js";

it.each([
  {name:"arrayLength",limits:{arrayLength:12},body:"return Array.from({length:40},(_,i)=>i).length",value:40},
  {name:"dataSize",limits:{dataSize:10000},body:"return new Array(20000).length",value:20000}
])("saves an execution frame before $name admission fails", async ({name, limits, body, value}) => {
  let effects = 0;
  const effect = () => {effects++; return "done";};
  const source = `effect();${body}`;
  const execution = run(source, {bindings: {effect}, budget: new Budget(limits)});
  await expect(execution).rejects.toMatchObject({code: "budgetExceeded", budget: name});
  const snapshot = JSON.parse(await dump(execution, {onFailure: "checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(await run(source, {snapshot, bindings: {effect}, budget: new Budget({maxCallDepth:100,dataSize:2000000,arrayLength:200000})}))
      .toMatchObject({ok:true, returnValue:value});
  }
  expect(effects).toBe(1);
});
