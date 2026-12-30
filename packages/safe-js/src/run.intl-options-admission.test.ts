import {expect,it,vi} from "vitest";
import {Budget,dump,run} from "./index.js";

it.each([
  'new Intl.NumberFormat("en",{currency:VALUE})',
  'new Intl.NumberFormat("en",{unit:VALUE})',
  '(1).toLocaleString("en",{currency:VALUE})',
  '(1).toLocaleString("en",{unit:VALUE})',
  '(1n).toLocaleString("en",{currency:VALUE})',
  '(1n).toLocaleString("en",{unit:VALUE})',
  'new Intl.DateTimeFormat("en",{timeZone:VALUE})',
  'new Date(0).toLocaleString("en",{timeZone:VALUE})',
  'new Date(0).toLocaleDateString("en",{timeZone:VALUE})',
  'new Date(0).toLocaleTimeString("en",{timeZone:VALUE})',
])("retains completed conversion in %s",async expression=>{
  const source=`try{return ${expression.replace("VALUE",'{toString(){mark();return 123456789012345678901234567890123456789012345678901234567890123456789n}}')}}catch(e){return e.name}`;
  const mark=vi.fn();const task=run(source,{bindings:{mark},budget:new Budget({stringLength:64})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  let snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  const next=run(source,{snapshot,bindings:{mark},budget:new Budget({maxSteps:1})});
  await expect(next).rejects.toMatchObject({budget:"steps"});
  snapshot=JSON.parse(await dump(next,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:"RangeError"});
  expect(mark).toHaveBeenCalledOnce();
});

it.each(["currency","unit","timeZone"])("preserves %s conversion errors before later options",async key=>{
  const next=key==="currency"?"currencyDisplay":key==="unit"?"unitDisplay":"weekday";
  const constructor=key==="timeZone"?"DateTimeFormat":"NumberFormat";
  for(const primitive of ['Symbol("x")','undefined','null']){
    const source=`const log=[];try{new Intl.${constructor}("en",{${key}:{[Symbol.toPrimitive](hint){log.push(hint);return ${primitive}}},get ${next}(){log.push("later");return "long"}})}catch(e){return [e.name,log]}`;
    expect(await run(source)).toMatchObject({ok:true,returnValue:[primitive.startsWith("Symbol")?"TypeError":"RangeError",["string"]]});
  }
});
