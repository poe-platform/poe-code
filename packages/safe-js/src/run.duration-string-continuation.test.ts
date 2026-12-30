import {expect,it} from "vitest";
import {Budget,dump,run} from "./index.js";

it.each(["format","formatToParts"])("formats Temporal duration strings with %s",async method=>{
  const source=`const formatter=new Intl.DurationFormat("en",{style:"long"});
    const inputs=["PT0S","-PT0.000000001S","P1Y2M3W4DT5H6M7.00800901S"];
    return inputs.map(input=>JSON.stringify(formatter.${method}(input))===JSON.stringify(formatter.${method}(Temporal.Duration.from(input))))`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:[true,true,true]});
});

it.each(["format","formatToParts"])("advances %s string parsing through repeated budget slices",async method=>{
  const source=`const formatter=new Intl.DurationFormat("en",{style:"digital"});let calls=0;await 0;
    const result=formatter.${method}((calls++,"PT1H2M3.123456789S"));return [calls,${method==="format"?'result':'result.map(part=>part.value).join("")'}]`;
  const expected={ok:true,returnValue:[1,"1:02:03.123456789"]};
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<200;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each(["format","formatToParts"])("keeps %s malformed strings and boxed strings distinct",async method=>{
  const source=`const formatter=new Intl.DurationFormat("en");const results=[];
    for(const input of ["PT1.0000000001S",new String("PT1S"),1n,Symbol()]){
      try{formatter.${method}(input)}catch(error){results.push(error.name)}
    }
    try{Intl.DurationFormat.prototype.${method}.call({},"PT1S")}catch(error){results.push(error.name)}
    return results`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:["RangeError","TypeError","TypeError","TypeError","TypeError"]});
});

it.each(["format","formatToParts"])("retains %s malformed-string failure across parsing slices",async method=>{
  const source=`const formatter=new Intl.DurationFormat("en");await 0;
    try{formatter.${method}("PT1.0000000001S")}catch(error){return error.name}`;
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;
  const expected={ok:true,returnValue:"RangeError"};expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<60;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});
