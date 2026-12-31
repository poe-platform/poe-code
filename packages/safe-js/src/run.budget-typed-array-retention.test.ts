import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  ...["Uint8Array", "Float16Array", "BigInt64Array"].flatMap(name => ["dataSize", "arrayLength"].map(budget => ({
    name:`${name} ${budget}`,budget,limit:10000,body:`const result=new ${name}(20000);return result.length;`,expected:20000
  }))),
  {name:"array-like allocation",budget:"dataSize",limit:3000,body:"let calls=0;const input={get length(){calls++;return 500;},0:7};const result=new Float64Array(input);return [result.length,result[0],calls];",expected:[500,7,1]},
  {name:"typed-array copy",budget:"dataSize",limit:2000,body:"const input=new Uint8Array(500);input[0]=7;const result=new Float64Array(input);return [result.length,result[0],input[0]];",expected:[500,7,7]},
  {name:"iterable retention",budget:"dataSize",limit:2000,body:"let calls=0,closed=0;function* values(){try{for(let i=0;i<800;i++){calls++;yield i;}}finally{closed++;}}const result=new Float64Array(values());return [result.length,result[799],calls,closed];",expected:[800,799,800,1]},
  {name:"iterable admission",budget:"arrayLength",limit:2,body:"let calls=0,closed=0;function* values(){try{for(let i=0;i<4;i++){calls++;yield i;}}finally{closed++;}}const result=new Uint8Array(values());return [result.length,result[3],calls,closed];",expected:[4,3,4,1]}
])("recovers typed-array $name without repeating completed work", async ({budget,limit,body,expected}) => {
  const source = `effect();${body}`;
  const effect = vi.fn();
  const task = run(source, {bindings:{effect}, budget:new Budget({[budget]:limit})});
  await expect(task).rejects.toMatchObject({code:"budgetExceeded",budget});
  expect(effect).toHaveBeenCalledOnce();
  const snapshot: RunSnapshot = JSON.parse(await dump(task, {onFailure:"checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  for (let cycle = 0; cycle < 2; cycle++)
    expect(await run(source, {snapshot, bindings:{effect}, budget:new Budget({dataSize:2000000,arrayLength:200000})}))
      .toMatchObject({ok:true,returnValue:expected});
  expect(effect).toHaveBeenCalledOnce();
});
