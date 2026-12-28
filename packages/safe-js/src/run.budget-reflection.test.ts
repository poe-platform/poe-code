import {expect, it} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {operation: "Reflect.get(o, 'x')", expected: 7},
  {operation: "Reflect.has(o, 'x')", expected: true},
  {operation: "Reflect.set(o, 'y', 8)", expected: true}
])("retains $operation across one-step slices", async ({operation, expected}) => {
  const source = `const o=Object.create(Object.create({x:7}));return ${operation};`;
  let snapshot: RunSnapshot | undefined;
  let result;
  for (let slice = 0; slice < 40; slice++) {
    const execution = run(source, {snapshot, budget: new Budget({maxSteps: 1})});
    try { result = await execution; break; }
    catch (error) { expect(error).toMatchObject({code: "budgetExceeded", budget: "steps"}); }
    snapshot = JSON.parse(await dump(execution, {onFailure: "checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok: true, returnValue: expected});
});

it.each([
  {name: "inherited getter", source: "let calls=0;const o=Object.create(Object.create({get x(){calls++;return 7;}}));return [Reflect.get(o,'x'),calls];", expected: [7,1]},
  {name: "inherited setter", source: "let calls=0;let value;const o=Object.create(Object.create({set x(v){calls++;value=v;}}));Reflect.set(o,'x',7);return [value,calls];", expected: [7,1]},
  {name: "get trap", source: "let calls=0;const o=new Proxy({},{get(){calls++;return 7;}});return [Reflect.get(o,'x'),calls];", expected: [7,1]},
  {name: "has trap", source: "let calls=0;const o=new Proxy({},{has(){calls++;return false;}});return [Reflect.has(o,'x'),calls];", expected: [false,1]},
  {name: "set trap", source: "let calls=0;const o=new Proxy({},{set(){calls++;return true;}});return [Reflect.set(o,'x',7),calls];", expected: [true,1]}
])("retains $name effects across one-step slices", async ({source, expected}) => {
  let snapshot: RunSnapshot | undefined;
  let result;
  for (let slice=0;slice<60;slice++) {
    const execution=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try {result=await execution;break;}
    catch(error) {expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});
