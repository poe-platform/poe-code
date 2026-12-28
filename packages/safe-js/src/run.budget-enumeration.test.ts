import {expect, it} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "called sync function", source: "function f(){let r='';for(const k in {a:1,b:2})r+=k;return r;}return f();", expected: "ab"},
  {name: "called async function", source: "async function f(){let r='';for(const k in {a:1,b:2})r+=k;return r;}return await f();", expected: "ab"},
  {name: "inherited keys", source: "const target=Object.create({x:1});target.y=2;let result='';for(const key in target)result+=key;return result;", expected: "yx"},
  {name: "proxy traversal", source: "let keys=0,prototypes=0;const target=new Proxy({x:1},{ownKeys(){keys++;return ['x'];},getPrototypeOf(){prototypes++;return null;}});let result='';for(const key in target)result+=key;return [result,keys,prototypes];", expected: ["x",1,1]},
  {name: "protected proxy keys", source: "const target=new Proxy(Object.preventExtensions({x:1,y:2}),{ownKeys(){return ['x','y'];}});let result='';for(const key in target)result+=key;return result;", expected: "xy"},
  {name: "nested proxy descriptors", source: "let calls=0;const inner=new Proxy({x:1},{getOwnPropertyDescriptor(t,k){calls++;return Object.getOwnPropertyDescriptor(t,k);}});const target=new Proxy(inner,{ownKeys(){return ['x'];}});let result='';for(const key in target)result+=key;return [result,calls];", expected: ["x",2]},
  {name: "proxy key getters", source: "let calls=0;const target=new Proxy({x:1},{ownKeys(){return {length:1,get 0(){calls++;return 'x';}};}});let result='';for(const key in target)result+=key;return [result,calls];", expected: ["x",1]}
].flatMap(test => [1,2].map(steps => ({...test,steps}))))("retains $name across $steps-step slices", async ({source, expected, steps}) => {
  expect(await run(source)).toMatchObject({ok:true,returnValue:expected});
  let snapshot: RunSnapshot | undefined;
  let result;
  for (let slice=0; slice<100; slice++) {
    const execution=run(source,{snapshot,budget:new Budget({maxSteps:steps})});
    try { result=await execution; break; }
    catch(error) {expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});
