import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "guest loop", body: "let total=0;for(let i=0;i<50;i++)total+=i;return total;", expected: 1225},
  {name: "native array fill", body: "const items=Array(200);items.fill(7);return items.length+items[199];", expected: 207},
  {name: "nested function", body: "function f(){let n=0;for(let i=0;i<50;i++)n+=i;return n;}return f();", expected: 1225},
  {name: "async function", body: "async function f(){await Promise.resolve();let n=0;for(let i=0;i<20;i++)n+=i;return n;}return await f();", expected: 190},
  {name: "promise handler", body: "return await Promise.resolve().then(()=>{let n=0;for(let i=0;i<20;i++)n+=i;return n;});", expected: 190},
  {name: "finally", body: "let n=0;try{for(let i=0;i<20;i++)n+=i;}finally{n+=5;}return n;", expected: 195},
  {name: "while loop", body: "let n=0;let i=0;while(i<50){n+=i++;}return n;", expected: 1225},
  {name: "concurrent async functions", body: "async function f(n){await Promise.resolve();let x=0;for(let i=0;i<n;i++)x+=i;return x;}const a=await Promise.all([f(10),f(20)]);return a[0]+a[1];", expected: 235},
  {name: "retained recursive scopes", body: "const f=n=>n<=0?0:n+f(n-1);return f(12);", expected: 78, limit: 45},
  {name: "queued promise jobs", body: "async function f(){await Promise.resolve();return 1;}return await Promise.all([f(),f(),f()]);", expected: [1,1,1], limit: 34},
  {name: "queued reaction and root loop", body: "let jobs=0;Promise.resolve(1).then(x=>{jobs+=x;});let s=0;for(let i=0;i<10;i++)s+=i;await 0;return [s,jobs];", expected: [45,1], limit: 30},
  {name: "class key call", body: "let n=0;function key(){effect();for(let i=0;i<15;i++)n+=i;return \"m\";}const C=class{[key()](){return n;}};return new C().m();", expected: 105, effects: 2, limit: 40},
  {name: "for-of iterator", body: "let n=0;for(const i of [1,2,3,4,5,6,7,8,9,10]){effect();n+=i;}return n;", expected: 55, effects: 11, limit: 61},
  {name: "array setters", body: "let n=0;const a={length:20,set 0(v){effect();n+=v;},set 1(v){effect();n+=v;}};Array.prototype.fill.call(a,7);return n;", expected: 14, effects: 3},
  {name: "array getters", body: "let n=0;const a={length:50,get 0(){effect();return 5;}};Array.prototype.copyWithin.call(a,1,0);return a[1];", expected: 5, effects: 2},
])("makes progress across equal step-budget slices in a $name", async ({body, expected, effects = 1, limit = 60}) => {
  const effect = vi.fn(() => undefined);
  const source = `effect();${body}`;
  let snapshot: RunSnapshot | undefined;
  let slices = 0;
  let result;
  for (; slices < 30; slices++) {
    const execution = run(source, {snapshot, bindings: {effect}, budget: new Budget({maxSteps: limit})});
    try { result = await execution; break; }
    catch (error) { expect(error).toMatchObject({code: "budgetExceeded", budget: "steps"}); }
    snapshot = JSON.parse(await dump(execution, {onFailure: "checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(slices).toBeGreaterThan(0);
  expect(result).toMatchObject({ok: true, returnValue: expected});
  expect(effect).toHaveBeenCalledTimes(effects);
});

it("charges work performed by a reissued operation during restore",async()=>{
  const {declareHostOperation}=await import("./index.js");
  const entered=Promise.withResolvers<void>();
  const pending=Promise.withResolvers<number>();
  const source="return await read();";
  const original=run(source,{bindings:{read:declareHostOperation(()=>{entered.resolve();return pending.promise;},"re-issue")}});
  await entered.promise;
  let snapshot;
  try{snapshot=JSON.parse(await dump(original));}
  finally{pending.resolve(7);await original;}
  const budget=new Budget({maxSteps:100});
  let charged=0;
  const result=await run(source,{snapshot,budget,bindings:{read:declareHostOperation(()=>{
    const before=budget.stepsUsed;budget.visitNode();charged=budget.stepsUsed-before;return 7;
  },"re-issue")}});
  expect(result).toMatchObject({ok:true,returnValue:7});
  expect(charged).toBe(1);
});
