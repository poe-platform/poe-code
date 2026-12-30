import {expect,it} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each([
  {name:"global assignment",source:"globalThis.x=0;let calls=0;const result=x=++calls;return [result,x,calls]",expected:[1,1,1]},
  {name:"global compound assignment",source:"globalThis.x=3;let calls=0;const result=x+=++calls;return [result,x,calls]",expected:[4,4,1]},
  {name:"global logical assignment",source:"globalThis.x=0;let calls=0;const result=x||=++calls;return [result,x,calls]",expected:[1,1,1]},
  {name:"global setter",source:"let calls=0,value;Object.defineProperty(globalThis,'x',{set(v){calls++;value=v}});x=7;return [calls,value]",expected:[1,7]},
  {name:"coercion removes strict binding",source:"globalThis.x={valueOf(){delete globalThis.x;return 7}};try{x+=1}catch(e){return [e.name,Object.hasOwn(globalThis,'x')]}",expected:["ReferenceError",false]},
])("retains $name across one-step slices",async({source,expected})=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue:expected});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});

it("resumes native parsing inside an identifier setter without repeating the setter",async()=>{
  const source="let calls=0;Object.defineProperty(globalThis,'x',{set(v){calls++;if(calls===1)JSON.parse('[1,2,3,4,5]')}});x=1;return calls";
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<80;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({code:'budgetExceeded',budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:1});
});
