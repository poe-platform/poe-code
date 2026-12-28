import {expect, it} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

const guestThen = `let calls=0;const p=Promise.resolve(1);
  p.then=function(f,r){calls++;return r(42);};return [p.catch(v=>v+1),calls];`;

it("retains a catch call's guest then after one budget cut", async () => {
  const task=run(guestThen,{budget:new Budget({maxSteps:25})});
  await expect(task).rejects.toMatchObject({code:"budgetExceeded",budget:"steps"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  expect(await run(guestThen,{snapshot})).toMatchObject({ok:true,returnValue:[43,1]});
});

it.each([
  {name:"catch guest then",source:guestThen,expected:[43,1],steps:1},
  {name:"catch then getter",source:"let gets=0,calls=0;const p={get then(){gets++;return (f,r)=>{calls++;return r(42);};}};return [Promise.prototype.catch.call(p,v=>v+1),gets,calls];",expected:[43,1,1],steps:1},
  {name:"catch proxy then",source:"let calls=0;const p={then:new Proxy((f,r)=>{calls++;return r(42);},{})};return [Promise.prototype.catch.call(p,v=>v+1),calls];",expected:[43,1],steps:2},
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
