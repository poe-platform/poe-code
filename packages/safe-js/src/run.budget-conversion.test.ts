import {expect, it} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name:"join separator conversion",source:"let calls=0;return [[1,2].join({toString(){calls++;return '-';}}),calls];",expected:["1-2",1],steps:1},
  {name:"join element conversion",source:"let calls=0;return [[{toString(){calls++;return 'a';}},2].join(','),calls];",expected:["a,2",1],steps:2},
  {name:"inherited primitive hook",source:"let gets=0,calls=0;const base={get [Symbol.toPrimitive](){gets++;return ()=>{calls++;return 'x';};}};const value=Object.create(Object.create(base));return [[value].join(),gets,calls];",expected:["x",1,1],steps:1},
  {name:"array length conversion",source:"let calls=0;const value={0:7,length:{valueOf(){calls++;return 1;}}};return [Array.prototype.join.call(value),calls];",expected:["7",1],steps:1}
])("retains $name across $steps-step slices",async({source,expected,steps})=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue:expected});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<80;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:steps})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});
