import {expect, it} from "vitest";
import {Budget, dump, run} from "./index.js";

it.each([
  {name:"recursive call",limits:{maxCallDepth:8},body:"function f(n){return n===0?0:1+f(--n)}return f(20)",value:20},
  {name:"constructor call",limits:{maxCallDepth:8},body:"function C(n){this.value=n===0?0:1+new C(--n).value}return new C(20).value",value:20},
  {name:"getter call",limits:{maxCallDepth:8},body:"let i=20;const o={get x(){return i===0?0:1+o[--i,'x']}};return o.x",value:20},
  {name:"native child call",limits:{maxCallDepth:1},body:"return Array.from({length:1},()=>7)[0]",value:7},
  {name:"promise callback",limits:{maxCallDepth:8},body:"function f(n){return n===0?0:1+f(--n)}return await Promise.resolve().then(()=>f(20))",value:20},
  {name:"native string conversion",limits:{maxCallDepth:8},body:"let n=20;const o={toString(){return n===0?'':(n--,String(o)+'x')}};return String(o).length",value:20}
])("saves an execution frame before $name admission fails", async ({limits, body, value}) => {
  let effects = 0;
  const effect = () => {effects++; return "done";};
  const source = `effect();${body}`;
  const execution = run(source, {bindings: {effect}, budget: new Budget(limits)});
  await expect(execution).rejects.toMatchObject({code: "budgetExceeded", budget: "callDepth"});
  let snapshot = JSON.parse(await dump(execution, {onFailure: "checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  const limited = run(source,{snapshot,bindings:{effect},budget:new Budget(limits)});
  await expect(limited).rejects.toMatchObject({budget:"callDepth"});
  snapshot=JSON.parse(await dump(limited,{onFailure:"checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(await run(source, {snapshot, bindings: {effect}, budget: new Budget({maxCallDepth:100,dataSize:10000,arrayLength:1000})}))
      .toMatchObject({ok:true, returnValue:value});
  }
  expect(effects).toBe(1);
});

it.each(["missing", "false", "child-frame", "incomplete-arguments"])("rejects a %s call admission marker", async mutation => {
  const source = "function f(n){return n===0?0:1+f(--n)}return f(20)";
  const execution = run(source,{budget:new Budget({maxCallDepth:8})});
  await expect(execution).rejects.toMatchObject({budget:"callDepth"});
  const snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
  const frames=Object.values(snapshot.heap) as Array<{kind:string;expressionStates?:Record<string,{enter?:boolean;frame?:unknown;index:number}>}>;
  const call=frames.flatMap(node=>Object.values(node.expressionStates??{})).find(call=>call.enter===true)!;
  expect(call).toBeDefined();
  if(mutation==="missing")delete call.enter;
  if(mutation==="false")call.enter=false;
  if(mutation==="child-frame")call.frame=snapshot.execution;
  if(mutation==="incomplete-arguments")call.index--;
  await expect(run(source,{snapshot})).rejects.toMatchObject({name:"SnapshotValidationError"});
});
