import {expect, it} from "vitest";
import {Budget, dump, run} from "./index.js";

it.each(["break", "throw 7", "proxy"])("retains sync iterator close across repeated slices: %s", async mode => {
  const source = `const log=[];const target={[Symbol.iterator](){return this},next(){return {value:1}},
    return(){log.push("a");log.push("b");return {done:true}}};
    const it=${mode === "proxy" ? 'new Proxy(target,{get(t,k,r){if(k==="return")log.push("get");return Reflect.get(t,k,r)}})' : "target"};
    try{for await(const x of it){${mode === "throw 7" ? "throw 7" : "break"}}}catch(e){log.push(e)}return log`;
  const expected = mode === "proxy" ? ["get", "a", "b"] : mode === "throw 7" ? ["a", "b", 7] : ["a", "b"];
  const initial = run(source);
  let snapshot = JSON.parse(await dump(initial)), result;
  expect(await initial).toMatchObject({ok:true,returnValue:expected});
  for (let slice = 0; slice < 100; slice++) {
    const task = run(source, {snapshot, budget:new Budget({maxSteps:2})});
    try {result = await task; break;}
    catch (error) {expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot = JSON.parse(await dump(task, {onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});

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
