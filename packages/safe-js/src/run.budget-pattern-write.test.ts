import {expect, it} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "default side effects", source: "let calls=0;const log=[];const box={set k(v){log.push(v)}};({a:box.k=(++calls,calls*10)}={a:undefined});return [calls,log];", expected: [1,[10]]},
  {name: "default call", source: "const log=[];function def(){log.push('def');return 99}const box={set k(v){log.push(v)}};({a:box.k=def()}={a:undefined});return log;", expected: ["def",99]},
  {name: "for-in member", source: "const box={};for(box.k in {a:1,b:2}){}return box.k;", expected: "b"},
  {name: "for-of member", source: "const box={};for(box.k of [1,2]){}return box.k;", expected: 2},
  {name: "computed reference and setter", source: `const log=[];const box={set k(v){log.push(v)}};
    function key(){log.push("key");return "k"}for(box[key()] in {a:1,b:2}){}return log;`, expected: ["key","a","key","b"]},
  {name: "object key conversion", source: "const log=[];const box={set k(v){log.push(v)}};const key={toString(){log.push('key');return 'k'}};for(box[key] in {a:1,b:2}){}return log;", expected: ["key","a","key","b"]},
  {name: "object pattern member", source: "const box={};for({x:box.k} of [{x:1},{x:2}]){}return box.k;", expected: 2},
  {name: "private setter", source: `const log=[];class C{set #k(v){log.push(v)}f(){for(this.#k in {a:1,b:2}){}}}new C().f();return log;`, expected: ["a","b"]},
  {name: "super setter", source: `const log=[];class B{set k(v){log.push(v)}}class C extends B{f(){for(super.k in {a:1,b:2}){}}}new C().f();return log;`, expected: ["a","b"]}
].flatMap(test => [1,2].map(steps => ({...test,steps}))))("retains $name writes across $steps-step slices", async ({source, expected, steps}) => {
  expect(await run(source)).toMatchObject({ok:true,returnValue:expected});
  let snapshot: RunSnapshot | undefined;
  let result;
  for (let slice=0; slice<160; slice++) {
    const execution=run(source,{snapshot,budget:new Budget({maxSteps:steps})});
    try { result=await execution; break; }
    catch(error) {expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});
