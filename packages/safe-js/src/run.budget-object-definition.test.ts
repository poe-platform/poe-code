import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "sync function getter", source: "function make(){return {get x(){effect();return 7;}};}return make().x;", expected: 7},
  {name: "expression arrow getter", source: "const make=()=>({get x(){effect();return 7;}});return make().x;", expected: 7},
  {name: "getter", source: "const o={get x(){effect();return 7;}};return o.x;", expected: 7},
  {name: "setter", source: "let value;const o={set x(v){effect();value=v;}};o.x=9;return value;", expected: 9},
  {name: "computed getter", source: "let keys=0;const o={[(keys++, 'x')]:1,get y(){effect();return this.x+keys;}};return o.y;", expected: 2}
])("retains an object $name definition across one-step slices", async ({source, expected}) => {
  const effect = vi.fn();
  let snapshot: RunSnapshot | undefined;
  let result;
  for (let slice = 0; slice < 40; slice++) {
    const execution = run(source, {snapshot, bindings: {effect}, budget: new Budget({maxSteps: 1})});
    try { result = await execution; break; }
    catch (error) { expect(error).toMatchObject({code: "budgetExceeded", budget: "steps"}); }
    snapshot = JSON.parse(await dump(execution, {onFailure: "checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok: true, returnValue: expected});
  expect(effect).toHaveBeenCalledTimes(1);
});

it.each(["Object", "Reflect"].flatMap(owner => [false,true].map(inherited => ({owner,inherited}))))("retains defineProperty via $owner with descriptor reads across one-step slices (inherited=$inherited)", async ({owner,inherited}) => {
  const source = `let calls=0;const descriptor={get value(){calls++;return 7;}};const object={};${owner}.defineProperty(object,'x',${inherited ? 'Object.create(Object.create(descriptor))' : 'descriptor'});return [object.x,calls];`;
  let snapshot: RunSnapshot | undefined;
  let result;
  for(let slice=0;slice<60;slice++) {
    const execution=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await execution;break;}catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:[7,1]});
});
