import {expect,it} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each([
  {source:'let n=0;const separator={toString(){n++;return "-"}};return [[1,2].join(separator),n];',expected:["1-2",1]},
  {source:'let n=0;const separator={toString(){n++;return "-"}};return [[1,2].join(...[separator]),n];',expected:["1-2",1]},
  {source:"return [1,2].join(',');",expected:"1,2"},
  {source:"let reads=0;const values=Object.create({get 0(){reads++;return 7;}});values.length=1;return [Array.prototype.join.call(values),reads];",expected:["7",1]}
])("retains array joining across one-step slices: $source",async({source,expected})=>{
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<100;slice++){
    const execution=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await execution;break;}catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});
