import {expect, it} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "fill", source: `let count=0;let log=[];const a={length:3,set 0(v){count+=1;log.push('s0');},set 1(v){count+=1;log.push('s1');}};Array.prototype.fill.call(a,7);return [count,log.join(',')];`, expected: [2,"s0,s1"]},
  {name: "copyWithin", source: `let count=0;let log=[];const a={length:4,get 0(){count+=1;log.push('g0');return 99;},set 1(v){count+=1;log.push('s1:'+v);}};Array.prototype.copyWithin.call(a,1,0,2);return [count,log.join(',')];`, expected: [2,"g0,s1:99"]},
  {name: "array iterator", source: `let count=0;let log=[];const a={get length(){return 5;},get 0(){count+=1;log.push('e0');return 1;},[Symbol.iterator]:Array.prototype[Symbol.iterator]};let s=0;for(const x of a)s+=(x||0);return [s,count,log.join(',')];`, expected: [1,1,"e0"]},
].flatMap(test => [40,43].map(limit => ({...test,limit}))))("retains $name callback effects across $limit-step slices", async ({source,expected,limit}) => {
  let snapshot: RunSnapshot | undefined;
  let result;
  for (let slice=0;slice<40;slice++) {
    const execution=run(source,{snapshot,budget:new Budget({maxSteps:limit})});
    try {result=await execution;break;}
    catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});
