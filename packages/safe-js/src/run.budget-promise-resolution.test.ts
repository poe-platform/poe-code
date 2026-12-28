import {expect, it} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "direct resolve", body: "const result=await Promise.resolve(value);return [result===value,calls];"},
  {name: "reaction result", body: "const result=await Promise.resolve().then(()=>value);return [result===value,calls];"},
  {name: "aggregate result", body: "const result=await Promise.all([Promise.resolve(value)]);return [result[0]===value,calls];"}
].flatMap(test => [34, 45, 60].map(limit => ({...test, limit}))))(
  "retains $name across $limit-step slices", async ({body, limit}) => {
    const source = `let calls=0;const value={get then(){calls++;return undefined;}};${body}`;
    const expected = await run(source);
    expect(expected.ok).toBe(true);
    let snapshot: RunSnapshot | undefined;
    let result;
    for (let slice=0; slice<30; slice++) {
      const execution=run(source, {snapshot, budget:new Budget({maxSteps:limit})});
      try { result=await execution; break; }
      catch (error) { expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"}); }
      snapshot=JSON.parse(await dump(execution, {onFailure:"checkpoint"}));
      expect(snapshot?.execution).toBeDefined();
    }
    expect(result).toMatchObject({ok:true,returnValue:expected.ok ? expected.returnValue : undefined});
  }
);

it.each(["all", "allSettled", "race", "any"])("retains Promise.%s factory ownership across eight-step slices", async method=>{
  const source=`return await Promise.${method}([1,2]);`;
  const expected=await run(source);
  let snapshot;
  let result;
  for(let slice=0;slice<50;slice++) {
    const execution=run(source,{snapshot,budget:new Budget({maxSteps:8})});
    try{result=await execution;break;}catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected.ok?expected.returnValue:undefined});
});


it.each([
  {name:"custom Promise constructor",source:"let n=0;function C(executor){n++;return new Promise(executor);}C.resolve=Promise.resolve;return [await Promise.all.call(C,[1,2]),n];"},
  {name:"Map constructor",source:"return await Promise.all(new Map([[1,2],[3,4]]));"},
  {name:"Set constructor",source:"return await Promise.all(new Set([1,2,3]));"}
])("retains $name through twenty-step slices",async({source})=>{
  const expected=await run(source);let snapshot,result;
  for(let slice=0;slice<40;slice++) {
    const execution=run(source,{snapshot,budget:new Budget({maxSteps:20})});
    try{result=await execution;break;}catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected.ok?expected.returnValue:undefined});
});

it.each(["Promise.resolve(value)","Promise.resolve().then(()=>value)"])("advances deep then-property resolution with one step: %s",async expression=>{
  const source=`let calls=0;const value=Object.create(Object.create({get then(){calls++;return undefined;}}));return [await ${expression}===value,calls];`;
  let snapshot,result;
  for(let slice=0;slice<70;slice++) {
    const execution=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await execution;break;}catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:[true,1]});
});
