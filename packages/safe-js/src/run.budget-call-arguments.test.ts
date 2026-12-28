import {expect, it} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name:"Function.apply",source:"let reads=0,calls=0;const args={get length(){reads++;return 2;},get 0(){reads++;return 1;},get 1(){reads++;return 2;}};function f(a,b){calls++;return a+b;}return [f.apply(null,args),reads,calls];"},
  {name:"Reflect.apply",source:"let reads=0,calls=0;const args={get length(){reads++;return 2;},get 0(){reads++;return 1;},get 1(){reads++;return 2;}};function f(a,b){calls++;return a+b;}return [Reflect.apply(f,null,args),reads,calls];"},
  {name:"Reflect.construct",source:"let reads=0,calls=0;const args={get length(){reads++;return 2;},get 0(){reads++;return 1;},get 1(){reads++;return 2;}};function F(a,b){calls++;this.value=a+b;}return [Reflect.construct(F,args).value,reads,calls];"}
].flatMap(test=>[1,2].map(steps=>({...test,steps}))))("retains $name arguments across $steps-step slices",async({source,steps})=>{
  const expected={ok:true,returnValue:[3,3,1]};
  expect(await run(source)).toMatchObject(expected);
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:steps})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});
