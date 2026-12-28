import {expect,it} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each([
  {source: "const x=1;return typeof x;", expected: "number"},
  {source: "return typeof absent;", expected: "undefined"}
])("resumes typeof an identifier with one step: $source", async ({source, expected}) => {
  let snapshot: RunSnapshot | undefined;
  let result;
  for (let slice=0; slice<15; slice++) {
    const execution=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try {result=await execution;break;}
    catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});

it.each([
  {name:"derived construction",source:"class A{constructor(x){this.x=x;}}class B extends A{constructor(x){super(x+1);}}return new B(5).x;",steps:25,expected:6},
  {name:"reaction registration after computation",source:"let s=0;for(let i=0;i<20;i++)s+=i;const p1=Promise.resolve().then(()=>s);return await p1;",steps:178,expected:190},
  {name:"reaction registration with a pending promise",source:"const p1=Promise.resolve().then(()=>1);const p2=Promise.resolve().then(()=>2);return await Promise.all([p1,p2]);",steps:18,expected:[1,2]}
])("retains execution when steps expire during $name",async({source,steps,expected})=>{
  const execution=run(source,{budget:new Budget({maxSteps:steps})});
  await expect(execution).rejects.toMatchObject({code:"budgetExceeded",budget:"steps"});
  const snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot,budget:new Budget({maxSteps:500})})).toMatchObject({ok:true,returnValue:expected});
});

it("advances a method call with one execution step per slice",async()=>{
  const source="const a=[0,0,0,0,0];a.fill(7);return a[4];";
  let snapshot:RunSnapshot|undefined;
  let result;
  for(let slice=0;slice<60;slice++){
    const execution=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await execution;break;}
    catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:7});
});

 it.each([24,25,26])("retains derived construction at step %i", async steps=>{
 const source="class A{constructor(x){this.x=x;}}class B extends A{constructor(x){super(x+1);}}return new B(5).x;";
 const execution=run(source,{budget:new Budget({maxSteps:steps})});
 await expect(execution).rejects.toMatchObject({code:"budgetExceeded",budget:"steps"});
 const snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
 expect(snapshot.execution).toBeDefined();
 expect(await run(source,{snapshot,budget:new Budget({maxSteps:500})})).toMatchObject({ok:true,returnValue:6});
 });
