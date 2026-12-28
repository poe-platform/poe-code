import {expect, it} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name:"custom String prototype",source:"let calls=0,gets=0;const value={toString(){calls++;return 'a';}};const proto={};const C=new Proxy(function(){},{get(t,k){if(k==='prototype'){gets++;return proto;}return Reflect.get(t,k);}});const box=Reflect.construct(String,[value],C);return [String.prototype.valueOf.call(box),Object.getPrototypeOf(box)===proto,calls,gets];",expected:["a",true,1,1],steps:1},
  {name:"custom Number prototype",source:"let calls=0,gets=0;const value={valueOf(){calls++;return 42;}};const proto={};const C=new Proxy(function(){},{get(t,k){if(k==='prototype'){gets++;return proto;}return Reflect.get(t,k);}});const box=Reflect.construct(Number,[value],C);return [Number.prototype.valueOf.call(box),Object.getPrototypeOf(box)===proto,calls,gets];",expected:[42,true,1,1],steps:1},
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
